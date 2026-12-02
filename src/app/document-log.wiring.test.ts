import { describe, it, expect, vi, afterEach } from 'vitest';
import nock from 'nock';
import {
  createDocumentLogWiring,
  createUiProcessDocumentLogAdapter,
} from './document-log.wiring';
import {
  DocumentLogAmbiguousError,
  DocumentLogError,
  LogStorageInaccessibleError,
  type DocumentLogPort,
  type RawManifestProviderPort,
} from '../features/document-log';
import { DOCUMENT_LOG_CONTEXT_KEY } from '../features/schema-driven-ui/ports';
import type { DocumentSpaceService } from '../features/document-space/domain';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';
import {
  GoogleSheetsApiError,
  GoogleSheetsNamedRangeNotFoundError,
  type SheetsClient,
} from '../infrastructure/sheets';
import { GoogleDriveClient } from '../infrastructure/drive/drive-client';
import { HandlebarsAdapter } from '../infrastructure/template-engine/handlebars-adapter';
import { CacheStore } from '../infrastructure/cache/cache-store';
import { CacheSession } from '../infrastructure/cache/cache-session';

describe('document-log.wiring', () => {
  afterEach(() => {
    nock.cleanAll();
  });

  const createManifestProvider = (): RawManifestProviderPort => ({
    getRawManifest: vi.fn().mockResolvedValue({
      documentTypes: ['./document-types/submittal-arch.json'],
      DocumentSpaceTypes: [
        {
          id: 'projects',
          displayName: 'Projects',
          spaceSchema: { allowedDocumentTypes: ['submittal-arch'] },
          storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
        },
        {
          id: 'proposals',
          displayName: 'Proposals',
          spaceSchema: { allowedDocumentTypes: ['submittal-arch'] },
          storageConfig: { provider: 'google_drive', fetchMethod: 'folders' },
          documentLog: {
            preferredFolderPath: '00 Admin',
            copyNameTemplate: '{{DocumentSpace.name}} Proposal Document Log',
          },
        },
      ],
      configuration: {
        documentLog: {
          preferredFolderPath: '1 Admin',
          fileNameContains: 'Document Log',
          excludePrefixes: ['Copy of '],
          excludeSubstrings: ['Template'],
          templateSpreadsheetId: 'tmpl-1',
          copyNameTemplate: '{{DocumentSpace.name}} Document Log',
        },
      },
    }),
    readParsedSchema: vi.fn().mockResolvedValue({
      key: 'submittal-arch',
      name: 'Submittal Arch',
      documentSchema: {
        fields: [
          { key: 'status', name: 'Status', type: 'string', required: true, options: { source: 'statuses', key: 'key' } },
          { key: 'section', name: 'Section', type: 'string', required: true },
          { key: 'number', name: 'Number', type: 'string', required: true },
          { key: 'revision', name: 'Revision', type: 'string', required: true },
          { key: 'title', name: 'Title', type: 'string', required: true },
          { key: 'date', name: 'Date', type: 'string', required: true },
          { key: 'contact', name: 'Contact', type: 'string', required: true, options: { source: 'contacts', key: 'key', name: 'name', allowUserInput: true } },
          { key: 'action', name: 'Action', type: 'string', required: true, options: { source: 'actions', key: 'key', name: 'name' } },
          { key: 'notes', name: 'Notes', type: 'string', required: false },
        ],
        identity: {
          idGroup: '{{section}}-{{number}}',
          idDocument: '{{section}}-{{number}}-{{revision}}',
          id: '{{section}}-{{number}}-{{revision}}-{{date}}-{{action.order}}',
        },
        options: {
          statuses: [{ key: 'Open' }],
          actions: [{ key: 'REC', name: 'Received', order: '1' }],
          contacts: [{ key: 'PMG', name: 'Pavarini McGovern' }],
        },
      },
      documentLogSchema: {
        provider: 'google_sheets',
        target: {
          sheetName: 'Submittal Arch',
          rangeName: 'Log_Submittal_Arch',
          extentMarker: '<--->',
          groupDividerMarker: '---',
        },
        grouping: {
          groupBy: 'idGroup',
          sortBy: 'id',
          groupSortOrder: 'asc',
          rowSortOrder: 'asc',
          duplicatePolicy: 'insert',
        },
        columns: {
          Status: { template: '{{status.key}}' },
          Section: { template: '{{section}}' },
          'Calc Link': { source: 'fileLink', label: 'Link' },
        },
      },
    }),
  });

  it('wires LogSchemaRegistryAdapter, default DocumentLogService, and per-request createDocumentLogService with overrides', async () => {
    const mockSheetsClient: SheetsClient = {
      readTable: vi.fn(),
      insertIntoGroupedList: vi.fn().mockResolvedValue({ rowNumber: 6, action: 'inserted', sheetId: 0 }),
      readNamedRange: vi.fn(),
      writeNamedRange: vi.fn(),
    };
    const mockDriveClient = {
      searchFiles: vi.fn().mockResolvedValue([
        {
          id: 'log-sheet-1',
          name: 'Harborview Hotel Document Log',
          parents: ['admin-folder-1'],
          mimeType: 'application/vnd.google-apps.spreadsheet',
        },
      ]),
    } as unknown as GoogleDriveClient;

    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      driveClient: mockDriveClient,
      sheetsClient: mockSheetsClient,
    });

    await wiring.logSchemaRegistry.initialize();

    const doc = {
      type: 'submittal-arch',
      space: {
        id: 'space-1',
        typeId: 'projects',
        name: 'Harborview Hotel',
        abstractStorageId: 'drive-1',
      },
      data: {
        status: 'Open',
        section: '071200',
        number: '001',
        revision: '0',
        title: 'Waterproofing',
        date: '260204',
        contact: 'PMG',
        action: 'REC',
      },
    };

    const result = await wiring.documentLogService.writeLog({
      document: doc,
      fileUri: 'https://drive.google.com/file/d/file-99/view',
    });

    expect(result).toEqual({
      spreadsheetId: 'log-sheet-1',
      sheetName: 'Submittal Arch',
      sheetId: 0,
      rowNumber: 6,
      action: 'inserted',
      uri: 'https://docs.google.com/spreadsheets/d/log-sheet-1/edit#gid=0&range=6:6',
    });
    expect(mockSheetsClient.insertIntoGroupedList).toHaveBeenCalledWith(
      expect.objectContaining({
        target: {
          spreadsheetId: 'log-sheet-1',
          sheetName: 'Submittal Arch',
          rangeName: 'Log_Submittal_Arch',
          extentMarker: '<--->',
          groupDividerMarker: '---',
        },
        rowData: {
          Status: 'Open',
          Section: '071200',
          'Calc Link': {
            formula: '=HYPERLINK("https://drive.google.com/file/d/file-99/view", "Link")',
          },
        },
      })
    );

    // Per-request factory uses context.userOAuthToken and allows per-call overrides
    const overrideSheets: SheetsClient = {
      readTable: vi.fn(),
      insertIntoGroupedList: vi.fn().mockResolvedValue({ rowNumber: 9, action: 'inserted' }),
      readNamedRange: vi.fn(),
      writeNamedRange: vi.fn(),
    };
    const reqService = wiring.createDocumentLogService(
      { userOAuthToken: 'ya29.test-cred' },
      { driveClient: mockDriveClient, sheetsClient: overrideSheets }
    );
    const reqResult = await reqService.writeLog({ document: doc });
    expect(reqResult).toEqual({
      spreadsheetId: 'log-sheet-1',
      sheetName: 'Submittal Arch',
      rowNumber: 9,
      action: 'inserted',
      uri: 'https://docs.google.com/spreadsheets/d/log-sheet-1/edit',
    });
    expect('sheetId' in reqResult).toBe(false);
  });

  it('honors options.documentLogService override across default and per-request factory', () => {
    const overrideService = {
      requiresDocumentLog: vi.fn().mockReturnValue(true),
      queryUiContext: vi.fn().mockResolvedValue(undefined),
      resolveLog: vi.fn(),
      copyLog: vi.fn(),
      readLog: vi.fn(),
      writeLog: vi.fn(),
    };
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      documentLogService: overrideService,
    });

    expect(wiring.documentLogService).toBe(overrideService);
    expect(wiring.createDocumentLogService({ userOAuthToken: 'ya29.cred' })).toBe(overrideService);
  });

  it('authenticates per-request Drive and Sheets clients with context.userOAuthToken when no overrides are passed', async () => {
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });
    await wiring.logSchemaRegistry.initialize();

    const perReqCredential = 'ya29.per-request-user-cred';
    nock('https://www.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .get('/drive/v3/files')
      .query(true)
      .reply(200, {
        files: [
          {
            id: 'auth-log-1',
            name: 'Harborview Hotel Document Log',
            mimeType: 'application/vnd.google-apps.spreadsheet',
          },
        ],
      });

    nock('https://sheets.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .get('/v4/spreadsheets/auth-log-1')
      .query(true)
      .reply(200, {
        spreadsheetId: 'auth-log-1',
        sheets: [{ properties: { sheetId: 1, title: 'Submittal Arch' } }],
        namedRanges: [
          {
            namedRangeId: 'nr-1',
            name: 'Log_Submittal_Arch',
            range: {
              sheetId: 1,
              startRowIndex: 2,
              endRowIndex: 10,
              startColumnIndex: 0,
              endColumnIndex: 3,
            },
          },
        ],
      });

    nock('https://sheets.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .get(/\/v4\/spreadsheets\/auth-log-1\/values\/.*/)
      .query((q) => q.valueRenderOption === 'FORMATTED_VALUE')
      .reply(200, {
        values: [['Status', 'Section', 'Calc Link'], [], ['<--->'], [], ['<--->']],
      });

    nock('https://sheets.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .get('/v4/spreadsheets/auth-log-1/values:batchGet')
      .query((q) => q.valueRenderOption === 'FORMULA')
      .reply(200, {
        valueRanges: [{ values: [[]] }],
      });

    nock('https://sheets.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .post('/v4/spreadsheets/auth-log-1:batchUpdate')
      .reply(200, {});

    const perRequestService = wiring.createDocumentLogService({
      userOAuthToken: perReqCredential,
    });

    const result = await perRequestService.writeLog({
      document: {
        type: 'submittal-arch',
        space: {
          id: 'space-1',
          typeId: 'projects',
          name: 'Harborview Hotel',
          abstractStorageId: 'drive-1',
        },
        data: {
          status: 'Open',
          section: '071200',
        },
      },
    });

    expect(result).toEqual({
      spreadsheetId: 'auth-log-1',
      sheetName: 'Submittal Arch',
      sheetId: 1,
      rowNumber: 6,
      action: 'inserted',
      uri: 'https://docs.google.com/spreadsheets/d/auth-log-1/edit#gid=1&range=6:6',
    });
    expect(nock.isDone()).toBe(true);
  });

  it('discovers folder-backed space logs with DocumentSpaceTypes overrides over nock without calling resolveFolderPath', async () => {
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });
    await wiring.logSchemaRegistry.initialize();

    const perReqCredential = 'ya29.folder-proposal-cred';
    const driveScope = nock('https://www.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    });

    driveScope
      .get('/drive/v3/files/opp-folder-1')
      .query(true)
      .reply(200, {
        id: 'opp-folder-1',
        name: 'Tower Proposal',
        mimeType: 'application/vnd.google-apps.folder',
        driveId: 'marketing-sd',
      });

    driveScope
      .get('/drive/v3/files')
      .query(
        (queryObj) =>
          queryObj.driveId === 'marketing-sd' &&
          queryObj.corpora === 'drive' &&
          typeof queryObj.q === 'string' &&
          queryObj.q.includes('application/vnd.google-apps.spreadsheet')
      )
      .reply(200, {
        files: [
          {
            id: 'opp-log-1',
            name: 'Tower Proposal Document Log',
            parents: ['admin-00'],
            mimeType: 'application/vnd.google-apps.spreadsheet',
            webViewLink: 'https://docs.google.com/spreadsheets/d/opp-log-1/edit',
            modifiedTime: '2026-03-01T10:00:00.000Z',
          },
          {
            id: 'sibling-log-1',
            name: 'Other Proposal Document Log',
            parents: ['other-opp-folder'],
            mimeType: 'application/vnd.google-apps.spreadsheet',
            modifiedTime: '2026-03-02T10:00:00.000Z',
          },
        ],
      });

    driveScope
      .get('/drive/v3/files/admin-00')
      .query(true)
      .reply(200, {
        id: 'admin-00',
        name: '00 Admin',
        parents: ['opp-folder-1'],
        mimeType: 'application/vnd.google-apps.folder',
      });

    driveScope
      .get('/drive/v3/files/other-opp-folder')
      .query(true)
      .reply(200, {
        id: 'other-opp-folder',
        name: 'Other Proposal',
        parents: [],
        mimeType: 'application/vnd.google-apps.folder',
      });

    const perRequestService = wiring.createDocumentLogService({
      userOAuthToken: perReqCredential,
    });

    const resolution = await perRequestService.resolveLog({
      id: 'space-prop-1',
      typeId: 'proposals',
      name: 'Tower',
      abstractStorageId: 'opp-folder-1',
    });

    expect(resolution).toEqual({
      status: 'resolved',
      candidate: {
        id: 'opp-log-1',
        name: 'Tower Proposal Document Log',
        parents: ['admin-00'],
        webViewLink: 'https://docs.google.com/spreadsheets/d/opp-log-1/edit',
        modifiedTime: '2026-03-01T10:00:00.000Z',
      },
      candidates: [
        {
          id: 'opp-log-1',
          name: 'Tower Proposal Document Log',
          parents: ['admin-00'],
          webViewLink: 'https://docs.google.com/spreadsheets/d/opp-log-1/edit',
          modifiedTime: '2026-03-01T10:00:00.000Z',
        },
      ],
    });
    expect(nock.isDone()).toBe(true);
  });

  it('ranks ambiguous Shared Drive candidates across 3 tiers with lazy resolveFolderPath and fails fast on writeLog', async () => {
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });
    await wiring.logSchemaRegistry.initialize();

    const perReqCredential = 'ya29.ranking-cred';
    const driveScope = nock('https://www.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    });

    const matchingFiles = [
      {
        id: 'log-newer-other',
        name: 'Harborview Hotel Document Log (Draft)',
        parents: ['other-folder'],
        mimeType: 'application/vnd.google-apps.spreadsheet',
        modifiedTime: '2026-03-01T10:00:00.000Z',
      },
      {
        id: 'log-in-admin',
        name: 'Harborview Hotel Document Log (Admin)',
        parents: ['admin-folder-1'],
        mimeType: 'application/vnd.google-apps.spreadsheet',
        modifiedTime: '2026-01-01T10:00:00.000Z',
      },
      {
        id: 'log-exact-name',
        name: 'Harborview Hotel Document Log',
        parents: ['other-folder'],
        mimeType: 'application/vnd.google-apps.spreadsheet',
        modifiedTime: '2026-02-01T10:00:00.000Z',
      },
    ];

    const isSpreadsheetSearchQuery = (queryObj: Record<string, unknown>): boolean =>
      queryObj.driveId === 'drive-1' &&
      queryObj.corpora === 'drive' &&
      typeof queryObj.q === 'string' &&
      queryObj.q.includes('application/vnd.google-apps.spreadsheet');

    const isAdminFolderQuery = (queryObj: Record<string, unknown>): boolean =>
      typeof queryObj.q === 'string' &&
      queryObj.q.includes("'drive-1' in parents") &&
      queryObj.q.includes("name = '1 Admin'") &&
      queryObj.q.includes('application/vnd.google-apps.folder');

    // Call 1: resolveLog when '1 Admin' does not exist (none in "1 Admin" -> Tier 2 > Tier 3 modifiedTime)
    driveScope
      .get('/drive/v3/files')
      .query(isSpreadsheetSearchQuery)
      .reply(200, { files: matchingFiles });
    driveScope
      .get('/drive/v3/files')
      .query(isAdminFolderQuery)
      .reply(200, { files: [] });

    // Call 2 & 3: resolveLog and writeLog when '1 Admin' resolves to 'admin-folder-1'
    driveScope
      .get('/drive/v3/files')
      .query(isSpreadsheetSearchQuery)
      .times(2)
      .reply(200, { files: matchingFiles });
    driveScope
      .get('/drive/v3/files')
      .query(isAdminFolderQuery)
      .times(2)
      .reply(200, {
        files: [
          {
            id: 'admin-folder-1',
            name: '1 Admin',
            parents: ['drive-1'],
            mimeType: 'application/vnd.google-apps.folder',
          },
        ],
      });

    const perRequestService = wiring.createDocumentLogService({
      userOAuthToken: perReqCredential,
    });

    const space = {
      id: 'space-proj-1',
      typeId: 'projects',
      name: 'Harborview Hotel',
      abstractStorageId: 'drive-1',
    };

    const unpreferredResolution = await perRequestService.resolveLog(space);
    expect(unpreferredResolution.status).toBe('ambiguous');
    expect(unpreferredResolution.candidates.map((c) => c.id)).toEqual([
      'log-exact-name',
      'log-newer-other',
      'log-in-admin',
    ]);

    const rankedResolution = await perRequestService.resolveLog(space);
    expect(rankedResolution.status).toBe('ambiguous');
    expect(rankedResolution.candidates.map((c) => c.id)).toEqual([
      'log-in-admin',
      'log-exact-name',
      'log-newer-other',
    ]);

    await expect(
      perRequestService.writeLog({
        document: {
          type: 'submittal-arch',
          space,
          data: { status: 'Open', section: '071200' },
        },
      })
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(DocumentLogAmbiguousError);
      const ambiguousErr = err as DocumentLogAmbiguousError;
      expect(ambiguousErr.candidates.map((c) => c.id)).toEqual([
        'log-in-admin',
        'log-exact-name',
        'log-newer-other',
      ]);
      return true;
    });

    expect(nock.isDone()).toBe(true);
  }, 15_000);

  it('falls back to My Drive folder-backed discovery when space.typeId is unregistered', async () => {
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });
    await wiring.logSchemaRegistry.initialize();

    const perReqCredential = 'ya29.mydrive-fallback-cred';
    const driveScope = nock('https://www.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    });

    driveScope
      .get('/drive/v3/files/mydrive-folder-1')
      .query(true)
      .reply(200, {
        id: 'mydrive-folder-1',
        name: 'Riverfront',
        mimeType: 'application/vnd.google-apps.folder',
      });

    driveScope
      .get('/drive/v3/files')
      .query(
        (queryObj) =>
          queryObj.corpora === 'user' &&
          queryObj.driveId === undefined &&
          typeof queryObj.q === 'string' &&
          queryObj.q.includes('application/vnd.google-apps.spreadsheet')
      )
      .reply(200, {
        files: [
          {
            id: 'mydrive-log-1',
            name: 'Riverfront Document Log',
            parents: ['sub-admin-1'],
            mimeType: 'application/vnd.google-apps.spreadsheet',
          },
          {
            id: 'other-mydrive-log',
            name: 'Other Document Log',
            parents: ['unrelated-folder-1'],
            mimeType: 'application/vnd.google-apps.spreadsheet',
          },
        ],
      });

    driveScope
      .get('/drive/v3/files/sub-admin-1')
      .query(true)
      .reply(200, {
        id: 'sub-admin-1',
        name: '1 Admin',
        parents: ['mydrive-folder-1'],
        mimeType: 'application/vnd.google-apps.folder',
      });

    driveScope
      .get('/drive/v3/files/unrelated-folder-1')
      .query(true)
      .reply(200, {
        id: 'unrelated-folder-1',
        name: 'Other Project',
        parents: ['root'],
        mimeType: 'application/vnd.google-apps.folder',
      });

    const perRequestService = wiring.createDocumentLogService({
      userOAuthToken: perReqCredential,
    });

    const resolution = await perRequestService.resolveLog({
      id: 'space-custom-1',
      typeId: 'custom-unregistered',
      name: 'Riverfront',
      abstractStorageId: 'mydrive-folder-1',
    });

    expect(resolution).toEqual({
      status: 'resolved',
      candidate: {
        id: 'mydrive-log-1',
        name: 'Riverfront Document Log',
        parents: ['sub-admin-1'],
      },
      candidates: [
        {
          id: 'mydrive-log-1',
          name: 'Riverfront Document Log',
          parents: ['sub-admin-1'],
        },
      ],
    });
    expect(nock.isDone()).toBe(true);
  });

  it('ignores ambiguous preferredFolderPath (GoogleDriveAmbiguousPathError) in folder-backed space and ranks by overridden copyNameTemplate & modifiedTime over nock', async () => {
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });
    await wiring.logSchemaRegistry.initialize();

    const perReqCredential = 'ya29.folder-ambiguous-cred';
    const driveScope = nock('https://www.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    });

    driveScope
      .get('/drive/v3/files/opp-folder-2')
      .query(true)
      .reply(200, {
        id: 'opp-folder-2',
        name: 'Summit',
        mimeType: 'application/vnd.google-apps.folder',
        driveId: 'marketing-sd',
      });

    driveScope
      .get('/drive/v3/files')
      .query(
        (queryObj) =>
          queryObj.driveId === 'marketing-sd' &&
          queryObj.corpora === 'drive' &&
          typeof queryObj.q === 'string' &&
          queryObj.q.includes('application/vnd.google-apps.spreadsheet')
      )
      .reply(200, {
        files: [
          {
            id: 'prop-newer-nonexact',
            name: 'Summit Document Log Draft',
            parents: ['opp-folder-2'],
            mimeType: 'application/vnd.google-apps.spreadsheet',
            modifiedTime: '2026-04-01T10:00:00.000Z',
          },
          {
            id: 'prop-exact-older',
            name: 'summit proposal document log',
            parents: ['opp-folder-2'],
            mimeType: 'application/vnd.google-apps.spreadsheet',
            modifiedTime: '2026-01-01T10:00:00.000Z',
          },
        ],
      });

    // resolveFolderPath for overridden preferredFolderPath '00 Admin' finds 2 folders -> GoogleDriveAmbiguousPathError
    driveScope
      .get('/drive/v3/files')
      .query(
        (queryObj) =>
          typeof queryObj.q === 'string' &&
          queryObj.q.includes("'opp-folder-2' in parents") &&
          queryObj.q.includes("name = '00 Admin'") &&
          queryObj.q.includes('application/vnd.google-apps.folder')
      )
      .reply(200, {
        files: [
          { id: 'admin-dup-1', name: '00 Admin', parents: ['opp-folder-2'] },
          { id: 'admin-dup-2', name: '00 Admin', parents: ['opp-folder-2'] },
        ],
      });

    const perRequestService = wiring.createDocumentLogService({
      userOAuthToken: perReqCredential,
    });

    const resolution = await perRequestService.resolveLog({
      id: 'space-prop-2',
      typeId: 'proposals',
      name: 'Summit',
      abstractStorageId: 'opp-folder-2',
    });

    expect(resolution.status).toBe('ambiguous');
    expect(resolution.candidates.map((c) => c.id)).toEqual([
      'prop-exact-older',
      'prop-newer-nonexact',
    ]);
    expect(nock.isDone()).toBe(true);
  });

  it('exports createActivityHandler and createPerRequestActivityHandler with selectedLogId forwarding and overrides', async () => {
    const defaultWriteLog = vi.fn().mockResolvedValue({
      spreadsheetId: 'default-sheet',
      sheetName: 'Submittal Arch',
      rowNumber: 6,
      action: 'inserted',
      uri: 'https://docs.google.com/spreadsheets/d/default-sheet/edit',
    });
    const defaultReadLog = vi.fn().mockResolvedValue({
      spreadsheetId: 'default-sheet',
      sheetName: 'Submittal Arch',
      entries: [],
      warnings: [],
    });
    const defaultService = {
      requiresDocumentLog: vi.fn().mockReturnValue(true),
      queryUiContext: vi.fn().mockResolvedValue(undefined),
      resolveLog: vi.fn(),
      copyLog: vi.fn(),
      readLog: defaultReadLog,
      writeLog: defaultWriteLog,
    };
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      documentLogService: defaultService,
    });

    const sampleActivity = { type: 'WRITE_LOG', payload: {} };
    const sampleReadActivity = { type: 'READ_LOG', payload: {} };
    const sampleContext = {
      document: {
        type: 'submittal-arch',
        data: { title: 'Test' },
      },
      files: [{ id: 'f1', name: 'doc.pdf', uri: 'https://drive.google.com/file/d/f1/view' }],
      stepOutputs: {},
      contextVariables: {},
    };

    const defaultHandler = wiring.createActivityHandler({ selectedLogId: 'static-selected-1' });
    expect(defaultHandler.canHandle(sampleActivity)).toBe(true);
    expect(defaultHandler.canHandle(sampleReadActivity)).toBe(true);
    const defaultOutput = await defaultHandler.handle(sampleActivity, sampleContext);
    expect(defaultOutput).toEqual(expect.objectContaining({ success: true }));
    expect(defaultWriteLog).toHaveBeenCalledWith(
      expect.objectContaining({
        selectedLogId: 'static-selected-1',
        fileUri: 'https://drive.google.com/file/d/f1/view',
      })
    );

    // Honors options.documentLogService override while forwarding context.selectedLogId
    const perReqWithDefaultOverride = wiring.createPerRequestActivityHandler({
      userOAuthToken: 'ya29.cred',
      selectedLogId: 'ctx-selected-2',
    });
    const perReqOutput = await perReqWithDefaultOverride.handle(sampleActivity, sampleContext);
    expect(perReqOutput).toEqual(expect.objectContaining({ success: true }));
    expect(defaultWriteLog).toHaveBeenCalledWith(
      expect.objectContaining({ selectedLogId: 'ctx-selected-2' })
    );

    const perReqReadOutput = await perReqWithDefaultOverride.handle(sampleReadActivity, sampleContext);
    expect(perReqReadOutput).toEqual({
      success: true,
      contextVariables: {
        logEntries: [],
        logEntriesWarnings: [],
        documentLogRead: {
          spreadsheetId: 'default-sheet',
          sheetName: 'Submittal Arch',
          entryCount: 0,
          warningCount: 0,
        },
      },
    });
    expect(defaultReadLog).toHaveBeenCalledWith(
      expect.objectContaining({
        documentTypeKey: 'submittal-arch',
        selectedLogId: 'ctx-selected-2',
      })
    );

    // Honors per-request overrides.documentLogService over options.documentLogService
    const overrideWriteLog = vi.fn().mockResolvedValue({
      spreadsheetId: 'override-req-sheet',
      sheetName: 'Submittal Arch',
      sheetId: 101,
      rowNumber: 12,
      action: 'updated',
      uri: 'https://docs.google.com/spreadsheets/d/override-req-sheet/edit#gid=101&range=12:12',
    });
    const overrideHandler = wiring.createPerRequestActivityHandler(
      { selectedLogId: 'override-ctx-3' },
      {
        documentLogService: {
          requiresDocumentLog: vi.fn().mockReturnValue(true),
          queryUiContext: vi.fn().mockResolvedValue(undefined),
          resolveLog: vi.fn(),
          copyLog: vi.fn(),
          readLog: vi.fn(),
          writeLog: overrideWriteLog,
        },
      }
    );
    const overrideOutput = await overrideHandler.handle(sampleActivity, sampleContext);
    expect(overrideOutput).toEqual({
      success: true,
      contextVariables: {
        documentLogWrite: {
          spreadsheetId: 'override-req-sheet',
          sheetName: 'Submittal Arch',
          sheetId: 101,
          rowNumber: 12,
          action: 'updated',
          uri: 'https://docs.google.com/spreadsheets/d/override-req-sheet/edit#gid=101&range=12:12',
        },
      },
    });
    expect(overrideWriteLog).toHaveBeenCalledWith(
      expect.objectContaining({ selectedLogId: 'override-ctx-3' })
    );

    // Per-request sheetsClient override uses request-scoped SheetsClient
    const mockDriveClient = {
      searchFiles: vi.fn().mockResolvedValue([
        {
          id: 'req-sheet-id',
          name: 'Harborview Hotel Document Log',
          mimeType: 'application/vnd.google-apps.spreadsheet',
        },
      ]),
    } as unknown as GoogleDriveClient;
    const reqSheetsClient: SheetsClient = {
      readTable: vi.fn(),
      insertIntoGroupedList: vi.fn().mockResolvedValue({ rowNumber: 8, action: 'inserted' }),
      readNamedRange: vi.fn(),
      writeNamedRange: vi.fn(),
    };
    const liveWiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });
    await liveWiring.logSchemaRegistry.initialize();

    const liveHandler = liveWiring.createPerRequestActivityHandler(
      {},
      { driveClient: mockDriveClient, sheetsClient: reqSheetsClient }
    );
    const liveDoc = {
      type: 'submittal-arch',
      space: {
        id: 'space-1',
        typeId: 'projects',
        name: 'Harborview Hotel',
        abstractStorageId: 'drive-1',
      },
      data: {
        status: 'Open',
        section: '071200',
        number: '001',
        revision: '0',
        title: 'Waterproofing',
        date: '260204',
        contact: 'PMG',
        action: 'REC',
      },
    };
    const liveOut = await liveHandler.handle(sampleActivity, {
      document: liveDoc,
      files: [{ id: 'f1', name: 'doc.pdf', uri: 'https://drive.google.com/file/d/f1/view' }],
      stepOutputs: {},
      contextVariables: {},
    });
    expect(liveOut).toEqual(expect.objectContaining({ success: true }));
    expect(reqSheetsClient.insertIntoGroupedList).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ spreadsheetId: 'req-sheet-id' }),
      })
    );

    const directHandler = liveWiring.createPerRequestActivityHandler(
      { selectedLogId: 'direct-log-44' },
      { driveClient: mockDriveClient, sheetsClient: reqSheetsClient }
    );
    const directOut = await directHandler.handle(sampleActivity, {
      document: liveDoc,
      files: [{ id: 'f1', name: 'doc.pdf', uri: 'https://drive.google.com/file/d/f1/view' }],
      stepOutputs: {},
      contextVariables: {},
    });
    expect(directOut).toEqual(expect.objectContaining({ success: true }));
    expect(reqSheetsClient.insertIntoGroupedList).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ spreadsheetId: 'direct-log-44' }),
      })
    );
  });

  it('accepts a narrow LogTemplateEvaluatorPort with only evaluate() (no validate method required)', async () => {
    const evaluateOnly = vi.fn((template: string, context: Record<string, unknown>) =>
      template === '{{status.key}}' ? String((context.status as { key?: string })?.key ?? '') : 'eval-custom'
    );
    const mockSheetsClient: SheetsClient = {
      readTable: vi.fn(),
      insertIntoGroupedList: vi.fn().mockResolvedValue({ rowNumber: 7, action: 'inserted' }),
      readNamedRange: vi.fn(),
      writeNamedRange: vi.fn(),
    };
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      sheetsClient: mockSheetsClient,
      templateEvaluator: { evaluate: evaluateOnly },
    });
    await wiring.logSchemaRegistry.initialize();

    const result = await wiring.documentLogService.writeLog({
      document: {
        type: 'submittal-arch',
        data: {
          status: 'Open',
          section: '071200',
          number: '001',
          revision: '0',
          title: 'Waterproofing',
          date: '260204',
          contact: 'PMG',
          action: 'REC',
        },
      },
      selectedLogId: 'narrow-eval-log',
    });

    expect(result.rowNumber).toBe(7);
    expect(evaluateOnly).toHaveBeenCalled();
  });

  it('wires readRows to sheetsClient.readTable with linkColumns and hydrates FORMULA =HYPERLINK cells over nock', async () => {
    const mockSheetsClient: SheetsClient = {
      readTable: vi.fn().mockResolvedValue({
        headers: ['Status', 'Section', 'Calc Link'],
        formulaColumns: [],
        rows: [
          {
            rowNumber: 6,
            values: { Status: 'Open', Section: '071200', 'Calc Link': 'Link' },
            links: { 'Calc Link': 'https://drive.google.com/file/d/mock-read-1/view' },
          },
        ],
      }),
      insertIntoGroupedList: vi.fn(),
      readNamedRange: vi.fn(),
      writeNamedRange: vi.fn(),
    };

    const mockWiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      sheetsClient: mockSheetsClient,
    });
    await mockWiring.logSchemaRegistry.initialize();

    const mockReadResult = await mockWiring.documentLogService.readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'sheet-read-1',
    });

    expect(mockSheetsClient.readTable).toHaveBeenCalledWith({
      target: {
        spreadsheetId: 'sheet-read-1',
        sheetName: 'Submittal Arch',
        rangeName: 'Log_Submittal_Arch',
        extentMarker: '<--->',
        groupDividerMarker: '---',
      },
      linkColumns: ['Calc Link'],
    });
    expect(mockReadResult.spreadsheetId).toBe('sheet-read-1');
    expect(mockReadResult.sheetName).toBe('Submittal Arch');
    expect(mockReadResult.entries).toHaveLength(1);
    expect(mockReadResult.entries[0]).toEqual(
      expect.objectContaining({
        rowNumber: 6,
        fileUri: 'https://drive.google.com/file/d/mock-read-1/view',
        document: expect.objectContaining({
          type: 'submittal-arch',
          data: expect.objectContaining({
            status: { key: 'Open' },
            section: '071200',
          }),
        }),
      })
    );

    const nockWiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });
    await nockWiring.logSchemaRegistry.initialize();

    const perReqCredential = 'ya29.per-request-read-cred';
    nock('https://www.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .get('/drive/v3/files')
      .query(true)
      .reply(200, {
        files: [
          {
            id: 'nock-read-log-1',
            name: 'Harborview Hotel Document Log',
            mimeType: 'application/vnd.google-apps.spreadsheet',
          },
        ],
      });

    nock('https://sheets.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .get('/v4/spreadsheets/nock-read-log-1')
      .query(true)
      .reply(200, {
        spreadsheetId: 'nock-read-log-1',
        sheets: [{ properties: { sheetId: 1, title: 'Submittal Arch' } }],
        namedRanges: [
          {
            namedRangeId: 'nr-1',
            name: 'Log_Submittal_Arch',
            range: {
              sheetId: 1,
              startRowIndex: 2,
              endRowIndex: 10,
              startColumnIndex: 0,
              endColumnIndex: 3,
            },
          },
        ],
      });

    nock('https://sheets.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .get(/\/v4\/spreadsheets\/nock-read-log-1\/values\/.*/)
      .query((q) => q.valueRenderOption === 'FORMATTED_VALUE')
      .reply(200, {
        values: [
          ['Status', 'Section', 'Calc Link'],
          [],
          ['<--->'],
          ['Open', '071200', 'Link'],
          ['<--->'],
        ],
      });

    nock('https://sheets.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    })
      .get('/v4/spreadsheets/nock-read-log-1/values:batchGet')
      .query(
        (q) =>
          q.valueRenderOption === 'FORMULA' &&
          Array.isArray(q.ranges) &&
          q.ranges.length === 2
      )
      .reply(200, {
        valueRanges: [
          { values: [[]] },
          {
            values: [
              ['=HYPERLINK("https://drive.google.com/file/d/nock-read-file-1/view", "Link")'],
            ],
          },
        ],
      });

    const perRequestService = nockWiring.createDocumentLogService({
      userOAuthToken: perReqCredential,
    });
    const nockResult = await perRequestService.readLog({
      documentTypeKey: 'submittal-arch',
      space: {
        id: 'space-1',
        typeId: 'projects',
        name: 'Harborview Hotel',
        abstractStorageId: 'drive-1',
      },
    });

    expect(nockResult.spreadsheetId).toBe('nock-read-log-1');
    expect(nockResult.sheetName).toBe('Submittal Arch');
    expect(nockResult.entries).toHaveLength(1);
    expect(nockResult.entries[0]).toEqual(
      expect.objectContaining({
        rowNumber: 6,
        fileUri: 'https://drive.google.com/file/d/nock-read-file-1/view',
        document: expect.objectContaining({
          type: 'submittal-arch',
          data: expect.objectContaining({
            status: { key: 'Open' },
            section: '071200',
          }),
        }),
      })
    );
    expect(nock.isDone()).toBe(true);
  });

  it('wires ensureFolderPath and copyFile to GoogleDriveClient.ensureFolderPath and GoogleDriveClient.duplicate', async () => {
    const mockDriveClient = {
      searchFiles: vi.fn().mockResolvedValue([]),
      ensureFolderPath: vi.fn().mockResolvedValue({
        id: 'ensured-admin-1',
        name: '1 Admin',
        parents: ['drive-1'],
      }),
      duplicate: vi.fn().mockResolvedValue({
        id: 'copied-log-99',
        name: 'Harborview Hotel Document Log',
        parents: ['ensured-admin-1'],
        webViewLink: 'https://docs.google.com/spreadsheets/d/copied-log-99/edit',
        modifiedTime: '2026-03-05T12:00:00.000Z',
      }),
    } as unknown as GoogleDriveClient;

    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      driveClient: mockDriveClient,
    });
    await wiring.logSchemaRegistry.initialize();

    const result = await wiring.documentLogService.copyLog({
      id: 'space-1',
      typeId: 'projects',
      name: 'Harborview Hotel',
      abstractStorageId: 'drive-1',
    });

    expect(mockDriveClient.ensureFolderPath).toHaveBeenCalledWith('drive-1', ['1 Admin']);
    expect(mockDriveClient.duplicate).toHaveBeenCalledWith('tmpl-1', {
      targetFolderId: 'ensured-admin-1',
      newName: 'Harborview Hotel Document Log',
    });
    expect(result).toEqual({
      created: true,
      folderPath: '1 Admin',
      candidate: {
        id: 'copied-log-99',
        name: 'Harborview Hotel Document Log',
        parents: ['ensured-admin-1'],
        webViewLink: 'https://docs.google.com/spreadsheets/d/copied-log-99/edit',
        modifiedTime: '2026-03-05T12:00:00.000Z',
      },
    });
  });

  it('creates missing folder and copies template over nock, and stays idempotent when spreadsheet already exists', async () => {
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });
    await wiring.logSchemaRegistry.initialize();

    const perReqCredential = 'ya29.copy-log-cred';
    const driveScope = nock('https://www.googleapis.com', {
      reqheaders: { authorization: `Bearer ${perReqCredential}` },
    });

    // 1. resolveLog spreadsheet search returns empty
    driveScope
      .get('/drive/v3/files')
      .query(
        (q) =>
          q.driveId === 'drive-1' &&
          q.corpora === 'drive' &&
          typeof q.q === 'string' &&
          q.q.includes('application/vnd.google-apps.spreadsheet')
      )
      .reply(200, { files: [] });

    // 2. ensureFolderPath -> findOrCreateFolder checks existing folder '1 Admin'
    driveScope
      .get('/drive/v3/files')
      .query(
        (q) =>
          typeof q.q === 'string' &&
          q.q.includes("'drive-1' in parents") &&
          q.q.includes("name = '1 Admin'") &&
          q.q.includes("mimeType = 'application/vnd.google-apps.folder'")
      )
      .reply(200, { files: [] });

    // 3. ensureFolderPath -> creates '1 Admin' folder via POST /drive/v3/files
    driveScope
      .post(
        '/drive/v3/files',
        (body: Record<string, unknown>) =>
          body.name === '1 Admin' &&
          body.mimeType === 'application/vnd.google-apps.folder' &&
          Array.isArray(body.parents) &&
          body.parents[0] === 'drive-1'
      )
      .query((q) => q.supportsAllDrives === 'true')
      .reply(200, {
        id: 'created-admin-folder-1',
        name: '1 Admin',
        parents: ['drive-1'],
        mimeType: 'application/vnd.google-apps.folder',
      });

    // 4. duplicate -> copies template via POST /drive/v3/files/tmpl-1/copy
    driveScope
      .post(
        '/drive/v3/files/tmpl-1/copy',
        (body: Record<string, unknown>) =>
          body.name === 'Harborview Hotel Document Log' &&
          Array.isArray(body.parents) &&
          body.parents[0] === 'created-admin-folder-1'
      )
      .query((q) => q.supportsAllDrives === 'true')
      .reply(200, {
        id: 'copied-sheet-1',
        name: 'Harborview Hotel Document Log',
        parents: ['created-admin-folder-1'],
        mimeType: 'application/vnd.google-apps.spreadsheet',
        webViewLink: 'https://docs.google.com/spreadsheets/d/copied-sheet-1/edit',
      });

    const perRequestService = wiring.createDocumentLogService({
      userOAuthToken: perReqCredential,
    });
    const space = {
      id: 'space-1',
      typeId: 'projects',
      name: 'Harborview Hotel',
      abstractStorageId: 'drive-1',
    };

    const createdResult = await perRequestService.copyLog(space);
    expect(createdResult).toEqual({
      created: true,
      folderPath: '1 Admin',
      candidate: {
        id: 'copied-sheet-1',
        name: 'Harborview Hotel Document Log',
        parents: ['created-admin-folder-1'],
        webViewLink: 'https://docs.google.com/spreadsheets/d/copied-sheet-1/edit',
      },
    });
    expect(nock.isDone()).toBe(true);

    // 5. Idempotency: second call finds existing spreadsheet and performs no POST folder/copy calls
    driveScope
      .get('/drive/v3/files')
      .query(
        (q) =>
          q.driveId === 'drive-1' &&
          q.corpora === 'drive' &&
          typeof q.q === 'string' &&
          q.q.includes('application/vnd.google-apps.spreadsheet')
      )
      .reply(200, {
        files: [
          {
            id: 'copied-sheet-1',
            name: 'Harborview Hotel Document Log',
            parents: ['created-admin-folder-1'],
            mimeType: 'application/vnd.google-apps.spreadsheet',
            webViewLink: 'https://docs.google.com/spreadsheets/d/copied-sheet-1/edit',
          },
        ],
      });

    const idempotentResult = await perRequestService.copyLog(space);
    expect(idempotentResult).toEqual({
      created: false,
      folderPath: '1 Admin',
      candidate: {
        id: 'copied-sheet-1',
        name: 'Harborview Hotel Document Log',
        parents: ['created-admin-folder-1'],
        webViewLink: 'https://docs.google.com/spreadsheets/d/copied-sheet-1/edit',
      },
    });
    expect(nock.isDone()).toBe(true);
  });

  it('sanitizes GoogleSheets*Error into DocumentLogError in createSheetsStorageAdapter.readRows while re-throwing unrelated errors unchanged', async () => {
    const readTable = vi.fn();
    const mockSheetsClient: SheetsClient = {
      readTable,
      insertIntoGroupedList: vi.fn(),
      readNamedRange: vi.fn(),
      writeNamedRange: vi.fn(),
    };
    const mockDriveClient = {
      searchFiles: vi.fn().mockResolvedValue([
        {
          id: 's1',
          name: 'Harborview Hotel Document Log',
          parents: ['admin-folder-1'],
          mimeType: 'application/vnd.google-apps.spreadsheet',
        },
      ]),
    } as unknown as GoogleDriveClient;

    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      driveClient: mockDriveClient,
      sheetsClient: mockSheetsClient,
    });
    await wiring.logSchemaRegistry.initialize();

    // Case A: GoogleSheetsNamedRangeNotFoundError with prefix -> DocumentLogError with stripped message and cause
    const err1 = new GoogleSheetsNamedRangeNotFoundError(
      'GoogleSheetsNamedRangeNotFoundError: Range missing'
    );
    readTable.mockRejectedValueOnce(err1);
    const caughtA = await wiring.documentLogService
      .readLog({ documentTypeKey: 'submittal-arch', selectedLogId: 's1' })
      .catch((err: unknown) => err);
    expect(caughtA).toBeInstanceOf(DocumentLogError);
    expect((caughtA as DocumentLogError).message).toBe('Range missing');
    expect((caughtA as DocumentLogError).cause).toBe(err1);

    // Case B: GoogleSheetsApiError with blank message -> DocumentLogError with fallback message
    readTable.mockRejectedValueOnce(new GoogleSheetsApiError('   '));
    const caughtB = await wiring.documentLogService
      .readLog({ documentTypeKey: 'submittal-arch', selectedLogId: 's1' })
      .catch((err: unknown) => err);
    expect(caughtB).toBeInstanceOf(DocumentLogError);
    expect((caughtB as DocumentLogError).message).toBe('Unable to read Document Log storage.');

    // Case C: Error with GoogleSheets* name and string GoogleSheets*Error -> neither leaks GoogleSheets*Error
    const timeoutErr = new Error('GoogleSheetsTimeoutError: Timed out');
    timeoutErr.name = 'GoogleSheetsTimeoutError';
    readTable.mockRejectedValueOnce(timeoutErr);
    readTable.mockRejectedValueOnce('GoogleSheetsQuotaError: Rate limit exceeded');

    const uiResult = await wiring.documentLogService.queryUiContext({
      documentTypeKey: 'submittal-arch',
      space: {
        id: 'space-1',
        typeId: 'projects',
        name: 'Harborview Hotel',
        abstractStorageId: 'drive-1',
      },
      formData: {
        section: '071200',
        number: '001',
      },
    });
    expect(uiResult).toMatchObject({
      status: 'resolved',
      readStatus: 'read_error',
      readErrorMessage: 'Timed out',
    });
    expect(JSON.stringify(uiResult)).not.toContain('GoogleSheets');

    const caughtC = await wiring.documentLogService
      .readLog({ documentTypeKey: 'submittal-arch', selectedLogId: 's1' })
      .catch((err: unknown) => err);
    expect(caughtC).toBeInstanceOf(DocumentLogError);
    expect((caughtC as DocumentLogError).message).toBe('Rate limit exceeded');
    expect((caughtC as DocumentLogError).message).not.toContain('GoogleSheets');

    // Case D: Unrelated error is re-thrown unchanged
    const networkErr = new Error('ECONNRESET network failure');
    readTable.mockRejectedValueOnce(networkErr);
    const caughtD = await wiring.documentLogService
      .readLog({ documentTypeKey: 'submittal-arch', selectedLogId: 's1' })
      .catch((err: unknown) => err);
    expect(caughtD).not.toBeInstanceOf(DocumentLogError);
    expect(caughtD).toBe(networkErr);
  });

  it('maps Sheets 404 and non-quota 403 to LogStorageInaccessibleError in readNamedRanges, never quota-403, 400, 401, 429, or 5xx', async () => {
    const baseManifest = createManifestProvider();
    const baseDocType = (await baseManifest.readParsedSchema('./document-types/submittal-arch.json')) as Record<
      string,
      unknown
    >;
    const manifestWithOptions: RawManifestProviderPort = {
      getRawManifest: baseManifest.getRawManifest,
      readParsedSchema: vi.fn().mockResolvedValue({
        ...baseDocType,
        documentSchema: {
          ...(baseDocType.documentSchema as Record<string, unknown>),
          options: undefined,
          optionSources: { statuses: { provider: 'document_log', properties: ['key'] } },
        },
        documentLogSchema: {
          ...(baseDocType.documentLogSchema as Record<string, unknown>),
          optionBindings: {
            statuses: {
              sheetName: '_Config Submittal Arch',
              rangeName: 'Options_Statuses',
              endMarker: '---',
              columns: { Status: 'key' },
            },
          },
        },
      }),
    };

    const readNamedRangesBatch = vi.fn();
    const mockSheetsClient: SheetsClient = {
      readTable: vi.fn(),
      insertIntoGroupedList: vi.fn(),
      readNamedRange: vi.fn(),
      readNamedRangesBatch,
      writeNamedRange: vi.fn(),
    };
    const searchFiles = vi.fn().mockResolvedValue([
      {
        id: 'sheet-target-1',
        name: 'Harborview Hotel Document Log',
        parents: ['admin-folder-1'],
        mimeType: 'application/vnd.google-apps.spreadsheet',
      },
    ]);
    const mockDriveClient = { searchFiles } as unknown as GoogleDriveClient;

    const wiring = createDocumentLogWiring({
      manifestProvider: manifestWithOptions,
      driveClient: mockDriveClient,
      sheetsClient: mockSheetsClient,
    });
    await wiring.logSchemaRegistry.initialize();

    const space = {
      id: 'space-1',
      typeId: 'projects',
      name: 'Harborview Hotel',
      abstractStorageId: 'drive-1',
    };
    const readWithSameIdSpace = (selectedLogId = 'sheet-target-1') =>
      wiring.createDocumentLogService({}).readOptionTables!({
        documentTypeKey: 'submittal-arch',
        space,
        selectedLogId,
      });

    // 404 -> LogStorageInaccessibleError (same-ID guard stops repeat read, surfaces typed error)
    readNamedRangesBatch.mockRejectedValueOnce(
      new GoogleSheetsApiError('Google Sheets API error: Requested entity was not found.', {
        statusCode: 404,
      })
    );
    const err404 = await readWithSameIdSpace().catch((e: unknown) => e);
    expect(err404).toBeInstanceOf(LogStorageInaccessibleError);
    expect(err404).toBeInstanceOf(DocumentLogError);
    expect((err404 as LogStorageInaccessibleError).statusCode).toBe(404);
    expect((err404 as LogStorageInaccessibleError).spreadsheetId).toBe('sheet-target-1');
    expect(searchFiles).toHaveBeenCalledTimes(1);

    // Non-quota 403 -> LogStorageInaccessibleError
    readNamedRangesBatch.mockRejectedValueOnce(
      new GoogleSheetsApiError('Google Sheets API error: The caller does not have permission', {
        statusCode: 403,
        cause: {
          status: 403,
          errors: [{ reason: 'forbidden' }],
          message: 'The caller does not have permission',
        },
      })
    );
    const err403Perm = await readWithSameIdSpace().catch((e: unknown) => e);
    expect(err403Perm).toBeInstanceOf(LogStorageInaccessibleError);
    expect((err403Perm as LogStorageInaccessibleError).statusCode).toBe(403);
    expect(searchFiles).toHaveBeenCalledTimes(2);

    // Quota 403 via cause.errors[].reason -> DocumentLogError (NOT LogStorageInaccessibleError, 0 Drive calls)
    readNamedRangesBatch.mockRejectedValueOnce(
      new GoogleSheetsApiError('Google Sheets API error: Forbidden', {
        statusCode: 403,
        cause: {
          response: {
            status: 403,
            data: { error: { errors: [{ reason: 'rateLimitExceeded' }] } },
          },
          message: 'Forbidden',
        },
      })
    );
    const err403QuotaCause = await readWithSameIdSpace().catch((e: unknown) => e);
    expect(err403QuotaCause).toBeInstanceOf(DocumentLogError);
    expect(err403QuotaCause).not.toBeInstanceOf(LogStorageInaccessibleError);

    // Quota 403 via message -> DocumentLogError (NOT LogStorageInaccessibleError, 0 Drive calls)
    readNamedRangesBatch.mockRejectedValueOnce(
      new GoogleSheetsApiError('Google Sheets API error: Quota exceeded for quota group', {
        statusCode: 403,
      })
    );
    const err403QuotaMsg = await readWithSameIdSpace().catch((e: unknown) => e);
    expect(err403QuotaMsg).toBeInstanceOf(DocumentLogError);
    expect(err403QuotaMsg).not.toBeInstanceOf(LogStorageInaccessibleError);

    // 400 (range error & generic 400), 401, 429, 500, 503 -> DocumentLogError (NOT LogStorageInaccessibleError)
    const nonInaccessibleErrors: Array<[string, Error]> = [
      ['400-range', new GoogleSheetsNamedRangeNotFoundError('Google Sheets API error: Unable to parse range', { statusCode: 400 })],
      ['400-bad-req', new GoogleSheetsApiError('Google Sheets API error: Invalid argument', { statusCode: 400 })],
      ['401', new GoogleSheetsApiError('Google Sheets API error: Invalid Credentials', { statusCode: 401 })],
      ['429', new GoogleSheetsApiError('Google Sheets API error: Too Many Requests', { statusCode: 429 })],
      ['500', new GoogleSheetsApiError('Google Sheets API error: Internal error encountered', { statusCode: 500 })],
      ['503', new GoogleSheetsApiError('Google Sheets API error: The service is currently unavailable', { statusCode: 503 })],
    ];
    for (const [label, apiErr] of nonInaccessibleErrors) {
      readNamedRangesBatch.mockRejectedValueOnce(apiErr);
      const caught = await readWithSameIdSpace().catch((e: unknown) => e);
      expect(caught, `case ${label}`).toBeInstanceOf(DocumentLogError);
      expect(caught, `case ${label}`).not.toBeInstanceOf(LogStorageInaccessibleError);
    }

    // None of the non-inaccessible errors triggered additional Drive searches
    expect(searchFiles).toHaveBeenCalledTimes(2);
  });

  it('createUiProcessDocumentLogAdapter delegates requiresDocumentLog, maps resolveLog (missing/resolved/ambiguous), and maps copyLog', async () => {
    const space = {
      id: 'space-1',
      typeId: 'projects',
      name: 'Harborview Hotel',
      abstractStorageId: 'drive-1',
    };
    const mockService: DocumentLogPort = {
      requiresDocumentLog: vi.fn((key: string) => key === 'submittal-arch'),
      resolveLog: vi
        .fn()
        .mockResolvedValueOnce({
          status: 'missing',
          candidates: [],
          expectedFolderPath: '1 Admin',
        })
        .mockResolvedValueOnce({
          status: 'resolved',
          candidate: {
            id: 'log-1',
            name: 'Harborview Hotel Document Log',
            parents: ['folder-1'],
            webViewLink: 'https://docs.google.com/spreadsheets/d/log-1/edit',
            modifiedTime: '2026-10-19T12:00:00Z',
          },
          candidates: [
            {
              id: 'log-1',
              name: 'Harborview Hotel Document Log',
              parents: ['folder-1'],
            },
          ],
        })
        .mockResolvedValueOnce({
          status: 'ambiguous',
          candidates: [
            {
              id: 'log-a',
              name: 'Log A',
              parents: ['folder-1'],
              webViewLink: 'https://docs.google.com/spreadsheets/d/log-a/edit',
              modifiedTime: '2026-10-19T12:00:00Z',
            },
            {
              id: 'log-b',
              name: 'Log B',
              parentFolderName: '6 Construction',
            },
          ],
        }),
      copyLog: vi.fn().mockResolvedValue({
        created: true,
        folderPath: '1 Admin',
        candidate: {
          id: 'log-copied',
          name: 'Harborview Hotel Document Log',
          parents: ['folder-1'],
          webViewLink: 'https://docs.google.com/spreadsheets/d/log-copied/edit',
          modifiedTime: '2026-10-20T00:00:00Z',
        },
      }),
      queryUiContext: vi.fn(),
      readLog: vi.fn(),
      writeLog: vi.fn(),
    };

    const adapter = createUiProcessDocumentLogAdapter(mockService);

    expect(adapter.requiresDocumentLog('submittal-arch')).toBe(true);
    expect(adapter.requiresDocumentLog('rfi')).toBe(false);
    expect(mockService.requiresDocumentLog).toHaveBeenCalledWith('submittal-arch');
    expect(mockService.requiresDocumentLog).toHaveBeenCalledWith('rfi');

    const missingRes = await adapter.resolveLog(space);
    expect(missingRes).toEqual({
      status: 'missing',
      expectedFolderPath: '1 Admin',
    });

    const resolvedRes = await adapter.resolveLog(space);
    expect(resolvedRes).toEqual({
      status: 'resolved',
      candidate: { id: 'log-1', name: 'Harborview Hotel Document Log' },
    });
    expect(JSON.stringify(resolvedRes)).not.toContain('webViewLink');
    expect(JSON.stringify(resolvedRes)).not.toContain('parents');

    const ambiguousRes = await adapter.resolveLog(space);
    expect(ambiguousRes).toEqual({
      status: 'ambiguous',
      candidates: [
        { id: 'log-a', name: 'Log A' },
        { id: 'log-b', name: 'Log B' },
      ],
    });
    expect(JSON.stringify(ambiguousRes)).not.toContain('parentFolderName');

    const copyRes = await adapter.copyLog(space);
    expect(copyRes).toEqual({
      created: true,
      folderPath: '1 Admin',
      candidate: { id: 'log-copied', name: 'Harborview Hotel Document Log' },
    });
    expect(JSON.stringify(copyRes)).not.toContain('webViewLink');
  });

  it('createUiProcessDocumentLogPort and createUiContextQueryPort invoke ensureInitialized, honor overrides, authenticate per-request via WorkspaceExecutionContext, and memoize per-context via WeakMap', async () => {
    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
    });

    const ctx1: WorkspaceExecutionContext = { userOAuthToken: 'ya29.ctx-token-1' };
    const ctx2: WorkspaceExecutionContext = { userOAuthToken: 'ya29.ctx-token-2' };

    const mockSpaceService = {
      getAllTypes: vi.fn().mockReturnValue([
        {
          id: 'projects',
          displayName: 'Projects',
          spaceSchema: { allowedDocumentTypes: ['submittal-arch'] },
          storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
        },
      ]),
      getCollection: vi.fn().mockResolvedValue({
        type: {
          id: 'projects',
          displayName: 'Projects',
          spaceSchema: { allowedDocumentTypes: ['submittal-arch'] },
          storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
        },
        spaces: [
          {
            id: 'space-1',
            typeId: 'projects',
            name: 'Harborview Hotel',
            abstractStorageId: 'drive-1',
          },
        ],
      }),
    } as unknown as DocumentSpaceService;

    const getDocumentSpaceService = vi.fn().mockReturnValue(mockSpaceService);
    const ensureInitialized = vi.fn().mockImplementation(() => wiring.logSchemaRegistry.initialize());

    // 1. WeakMap memoization per WorkspaceExecutionContext when overrides omitted
    const port1a = wiring.createUiContextQueryPort(ctx1, {
      getDocumentSpaceService,
      ensureInitialized,
    });
    const port1b = wiring.createUiContextQueryPort(ctx1, {
      getDocumentSpaceService,
      ensureInitialized,
    });
    const port2 = wiring.createUiContextQueryPort(ctx2, {
      getDocumentSpaceService,
      ensureInitialized,
    });
    const port1Override = wiring.createUiContextQueryPort(ctx1, {
      getDocumentSpaceService,
      ensureInitialized,
      overrides: {},
    });

    expect(port1a).toBe(port1b);
    expect(port2).not.toBe(port1a);
    expect(port1Override).not.toBe(port1a);

    // 2. createUiProcessDocumentLogPort awaits ensureInitialized and authenticates via ctx1.userOAuthToken
    nock('https://www.googleapis.com', {
      reqheaders: { authorization: 'Bearer ya29.ctx-token-1' },
    })
      .get('/drive/v3/files')
      .query(
        (q) =>
          q.driveId === 'drive-1' &&
          typeof q.q === 'string' &&
          q.q.includes("name contains 'Document Log'")
      )
      .reply(200, {
        files: [
          {
            id: 'log-1',
            name: 'Harborview Hotel Document Log',
            mimeType: 'application/vnd.google-apps.spreadsheet',
          },
        ],
      });

    const processPort = await wiring.createUiProcessDocumentLogPort(ctx1, {
      ensureInitialized,
    });
    expect(ensureInitialized).toHaveBeenCalledTimes(1);

    const resolveResult = await processPort.resolveLog({
      id: 'space-1',
      typeId: 'projects',
      name: 'Harborview Hotel',
      abstractStorageId: 'drive-1',
    });
    expect(resolveResult).toEqual({
      status: 'resolved',
      candidate: { id: 'log-1', name: 'Harborview Hotel Document Log' },
    });
    expect(nock.isDone()).toBe(true);

    // 3. createUiContextQueryPort with overrides invokes ensureInitialized and returns mapped DocumentLogPanelContext
    const overrideDriveClient = {
      searchFiles: vi.fn().mockResolvedValue([
        {
          id: 'log-override-1',
          name: 'Harborview Hotel Document Log',
          webViewLink: 'https://docs.google.com/spreadsheets/d/log-override-1/edit',
        },
      ]),
    } as unknown as GoogleDriveClient;
    const overrideSheetsClient: SheetsClient = {
      readTable: vi.fn(),
      insertIntoGroupedList: vi.fn(),
      readNamedRange: vi.fn(),
      writeNamedRange: vi.fn(),
    };

    const queryPortWithOverrides = wiring.createUiContextQueryPort(ctx1, {
      getDocumentSpaceService,
      ensureInitialized,
      overrides: {
        driveClient: overrideDriveClient,
        sheetsClient: overrideSheetsClient,
      },
    });

    const contextResult = await queryPortWithOverrides.queryContext([DOCUMENT_LOG_CONTEXT_KEY], {
      documentTypeKey: 'submittal-arch',
      spaceId: 'space-1',
    });

    expect(ensureInitialized).toHaveBeenCalledTimes(2);
    expect(contextResult).toEqual({
      [DOCUMENT_LOG_CONTEXT_KEY]: {
        status: 'resolved',
        spaceName: 'Harborview Hotel',
        activeCandidate: {
          name: 'Harborview Hotel Document Log',
          url: 'https://docs.google.com/spreadsheets/d/log-override-1/edit',
        },
        readStatus: 'idle_incomplete_id',
        missingIdFields: ['Section', 'Number'],
      },
    });
  });

  it('exposes segregated documentLogBulkAdmin separately from runtime documentLogService and delegates writeLogBatch to SheetsClient.writeGroupedListBatch', async () => {
    const writeGroupedListBatch = vi.fn().mockResolvedValue({
      writtenRows: 1,
      groupCount: 1,
      sheetId: 12,
      firstRowNumber: 6,
      lastRowNumber: 6,
    });
    const readNamedRangesBatch = vi.fn().mockResolvedValue({});

    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      sheetsClient: {
        readTable: vi.fn(),
        insertIntoGroupedList: vi.fn(),
        readNamedRange: vi.fn(),
        writeNamedRange: vi.fn(),
        readNamedRangesBatch,
        writeGroupedListBatch,
      } as unknown as import('../infrastructure/sheets').SheetsClient,
    });
    await wiring.logSchemaRegistry.initialize();

    expect(wiring.documentLogBulkAdmin).toBeDefined();
    expect(typeof wiring.documentLogBulkAdmin.writeLogBatch).toBe('function');

    const res = await wiring.documentLogBulkAdmin.writeLogBatch({
      documentTypeKey: 'submittal-arch',
      space: {
        id: 'space-1',
        typeId: 'projects',
        name: 'Harborview Hotel',
        abstractStorageId: 'drive-1',
      },
      selectedLogId: 'log-1',
      items: [
        {
          document: {
            type: 'submittal-arch',
            data: {
              status: 'Closed',
              section: '033000',
              number: '001',
              revision: '0',
              title: 'Concrete',
              date: '260115',
              contact: 'STR',
              action: 'APP',
            },
          },
        },
      ],
    });

    expect(res.writtenRows).toBe(1);
    expect(writeGroupedListBatch).toHaveBeenCalledTimes(1);
  });

  it('reuses injected templateEvaluator for both parsing and evaluation without instantiating a fallback HandlebarsAdapter', async () => {
    const delegate = new HandlebarsAdapter();
    const parseSpy = vi.fn((template: string) => delegate.parseMustacheTemplate(template));
    const evaluateSpy = vi.fn((template: string, context: Record<string, unknown>) =>
      delegate.evaluate(template, context)
    );
    const mockSheetsClient: SheetsClient = {
      readTable: vi.fn(),
      insertIntoGroupedList: vi.fn().mockResolvedValue({ rowNumber: 8, action: 'inserted' }),
      readNamedRange: vi.fn(),
      writeNamedRange: vi.fn(),
    };

    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      sheetsClient: mockSheetsClient,
      templateEvaluator: {
        parseMustacheTemplate: parseSpy,
        evaluate: evaluateSpy,
      },
    });
    await wiring.logSchemaRegistry.initialize();

    const result = await wiring.documentLogService.writeLog({
      document: {
        type: 'submittal-arch',
        data: {
          status: 'Open',
          section: '071200',
          number: '001',
          revision: '0',
          title: 'Waterproofing',
          date: '260204',
          contact: 'PMG',
          action: 'REC',
        },
      },
      selectedLogId: 'shared-eval-log',
    });

    expect(result.rowNumber).toBe(8);
    expect(parseSpy).toHaveBeenCalled();
    expect(evaluateSpy).toHaveBeenCalled();
  });

  it('invalidates log:<spreadsheetId> instance-wide on insertRow success and failure and records on active CacheSession', async () => {
    const cacheStore = new CacheStore();
    const sessions = new WeakMap<WorkspaceExecutionContext, CacheSession>();
    const getCacheSession = (context: WorkspaceExecutionContext): CacheSession => {
      let session = sessions.get(context);
      if (!session) {
        session = new CacheSession({
          store: cacheStore,
          principalKey: context.principalKey,
        });
        sessions.set(context, session);
      }
      return session;
    };

    const readTable = vi.fn().mockResolvedValue({ headers: [], rows: [] });
    const readNamedRangesBatch = vi.fn().mockResolvedValue({});
    const insertIntoGroupedList = vi
      .fn()
      .mockResolvedValueOnce({ rowNumber: 8, action: 'inserted', sheetId: 1 })
      .mockRejectedValueOnce(new Error('Sheets 500 during insertRow'));

    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      sheetsClient: {
        readTable,
        insertIntoGroupedList,
        readNamedRange: vi.fn(),
        writeNamedRange: vi.fn(),
        readNamedRangesBatch,
      } as unknown as SheetsClient,
      cacheStore,
      getCacheSession,
    });
    await wiring.logSchemaRegistry.initialize();

    const bobCtx: WorkspaceExecutionContext = { principalKey: 'user:bob' };

    // Warm Bob's readRows cache for spreadsheet 'log-shared-1'
    const bobService = wiring.getPerRequestService(bobCtx);
    await bobService.readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-shared-1',
    });
    expect(readTable).toHaveBeenCalledTimes(1);

    // Warm hit for Bob before Alice writes
    await wiring.getPerRequestService(bobCtx).readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-shared-1',
    });
    expect(readTable).toHaveBeenCalledTimes(1);

    // Alice writes to 'log-shared-1' -> invalidates log:log-shared-1 across all users
    const aliceWriteCtx: WorkspaceExecutionContext = { principalKey: 'user:alice' };
    await wiring.getPerRequestService(aliceWriteCtx).writeLog({
      document: {
        type: 'submittal-arch',
        data: {
          status: 'Open',
          section: '071200',
          number: '001',
          revision: '0',
          title: 'Waterproofing',
          date: '260204',
          contact: 'PMG',
          action: 'REC',
        },
      },
      selectedLogId: 'log-shared-1',
    });

    expect(getCacheSession(aliceWriteCtx).getSummary().invalidatedTagPrefixes).toContain('log:');

    // Bob's next read must miss and re-fetch
    const bobAfterSuccessCtx: WorkspaceExecutionContext = { principalKey: 'user:bob' };
    await wiring.getPerRequestService(bobAfterSuccessCtx).readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-shared-1',
    });
    expect(readTable).toHaveBeenCalledTimes(2);

    // Alice's insertRow fails -> try/finally still invalidates log:log-shared-1
    const aliceFailCtx: WorkspaceExecutionContext = { principalKey: 'user:alice' };
    await expect(
      wiring.getPerRequestService(aliceFailCtx).writeLog({
        document: {
          type: 'submittal-arch',
          data: {
            status: 'Open',
            section: '071200',
            number: '002',
            revision: '0',
            title: 'Sealants',
            date: '260204',
            contact: 'PMG',
            action: 'REC',
          },
        },
        selectedLogId: 'log-shared-1',
      })
    ).rejects.toThrow('Sheets 500 during insertRow');

    expect(getCacheSession(aliceFailCtx).getSummary().invalidatedTagPrefixes).toContain('log:');

    const bobAfterFailCtx: WorkspaceExecutionContext = { principalKey: 'user:bob' };
    await wiring.getPerRequestService(bobAfterFailCtx).readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-shared-1',
    });
    expect(readTable).toHaveBeenCalledTimes(3);
  });

  it('invalidates log:<spreadsheetId> instance-wide on writeRowsBatch success and failure via documentLogBulkAdmin', async () => {
    const cacheStore = new CacheStore();
    const sessions = new WeakMap<WorkspaceExecutionContext, CacheSession>();
    const getCacheSession = (context: WorkspaceExecutionContext): CacheSession => {
      let session = sessions.get(context);
      if (!session) {
        session = new CacheSession({
          store: cacheStore,
          principalKey: context.principalKey,
        });
        sessions.set(context, session);
      }
      return session;
    };

    const readTable = vi.fn().mockResolvedValue({ headers: [], rows: [] });
    const readNamedRangesBatch = vi.fn().mockResolvedValue({});
    const writeGroupedListBatch = vi
      .fn()
      .mockResolvedValueOnce({
        writtenRows: 1,
        groupCount: 1,
        sheetId: 12,
        firstRowNumber: 6,
        lastRowNumber: 6,
      })
      .mockRejectedValueOnce(new Error('Sheets 500 during writeRowsBatch'));

    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      sheetsClient: {
        readTable,
        insertIntoGroupedList: vi.fn(),
        readNamedRange: vi.fn(),
        writeNamedRange: vi.fn(),
        readNamedRangesBatch,
        writeGroupedListBatch,
      } as unknown as SheetsClient,
      cacheStore,
      getCacheSession,
    });
    await wiring.logSchemaRegistry.initialize();

    const aliceCtx: WorkspaceExecutionContext = { principalKey: 'user:alice' };
    const bobCtx: WorkspaceExecutionContext = { principalKey: 'user:bob' };

    // Warm both Alice and Bob
    await wiring.getPerRequestService(aliceCtx).readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-batch-1',
    });
    await wiring.getPerRequestService(bobCtx).readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-batch-1',
    });
    expect(readTable).toHaveBeenCalledTimes(2);

    const batchRequest = {
      documentTypeKey: 'submittal-arch',
      space: {
        id: 'space-1',
        typeId: 'projects',
        name: 'Harborview Hotel',
        abstractStorageId: 'drive-1',
      },
      selectedLogId: 'log-batch-1',
      items: [
        {
          document: {
            type: 'submittal-arch',
            data: {
              status: 'Closed',
              section: '033000',
              number: '001',
              revision: '0',
              title: 'Concrete',
              date: '260115',
              contact: 'STR',
              action: 'APP',
            },
          },
        },
      ],
    };

    await wiring.documentLogBulkAdmin.writeLogBatch(batchRequest);

    // Both Alice and Bob must miss and re-fetch
    await wiring.getPerRequestService({ principalKey: 'user:alice' }).readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-batch-1',
    });
    await wiring.getPerRequestService({ principalKey: 'user:bob' }).readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-batch-1',
    });
    expect(readTable).toHaveBeenCalledTimes(4);

    // Failed writeRowsBatch also invalidates via try/finally
    await expect(wiring.documentLogBulkAdmin.writeLogBatch(batchRequest)).rejects.toThrow(
      'Sheets 500 during writeRowsBatch'
    );

    await wiring.getPerRequestService({ principalKey: 'user:bob' }).readLog({
      documentTypeKey: 'submittal-arch',
      selectedLogId: 'log-batch-1',
    });
    expect(readTable).toHaveBeenCalledTimes(5);
  });

  it('copyLog skips invalidation on created:false and pre-write failures, and invalidates space/discovery tags in try/finally once writes start', async () => {
    const cacheStore = new CacheStore();
    const sessions = new WeakMap<WorkspaceExecutionContext, CacheSession>();
    const getCacheSession = (context: WorkspaceExecutionContext): CacheSession => {
      let session = sessions.get(context);
      if (!session) {
        session = new CacheSession({
          store: cacheStore,
          principalKey: context.principalKey,
        });
        sessions.set(context, session);
      }
      return session;
    };

    const searchFiles = vi
      .fn()
      // 1. Bob warms discovery:spreadsheets + space:drive-copy-1
      .mockResolvedValueOnce([{ id: 'existing-log-1', name: 'Harborview Document Log', parents: ['folder-1'] }])
      // 2. Alice copyLog -> resolved (created: false)
      .mockResolvedValueOnce([{ id: 'existing-log-1', name: 'Harborview Document Log', parents: ['folder-1'] }])
      // 3. Alice copyLog -> pre-write failure (searchFiles rejects)
      .mockRejectedValueOnce(new Error('Drive 503 during resolveLog'))
      // 4. Alice copyLog -> missing, then copyFile fails mid-write
      .mockResolvedValueOnce([])
      // 5. Bob re-warms after mid-write failure
      .mockResolvedValueOnce([])
      // 6. Alice copyLog -> missing, then copyFile succeeds (created: true)
      .mockResolvedValueOnce([])
      // 7. Bob re-warms after created:true
      .mockResolvedValueOnce([{ id: 'copied-log-1', name: 'Harborview Document Log', parents: ['folder-1'] }]);

    const getFileMetadata = vi.fn().mockResolvedValue({
      id: 'folder-1',
      name: 'Submittals',
      parents: ['drive-copy-1'],
      driveId: 'drive-copy-1',
    });
    const listFolders = vi.fn().mockResolvedValue({ folders: [] });
    const ensureFolderPath = vi.fn().mockResolvedValue({ id: 'target-folder-1', name: 'Submittals' });
    const duplicate = vi
      .fn()
      .mockImplementationOnce(async () => {
        throw new Error('Drive 500 during copyFile');
      })
      .mockResolvedValueOnce({ id: 'copied-log-1', name: 'Harborview - Submittal Log' });

    const driveClient = {
      searchFiles,
      getFileMetadata,
      listFolders,
      ensureFolderPath,
      duplicate,
    } as unknown as GoogleDriveClient;

    const wiring = createDocumentLogWiring({
      manifestProvider: createManifestProvider(),
      driveClient,
      cacheStore,
      getCacheSession,
    });
    await wiring.logSchemaRegistry.initialize();

    const space = {
      id: 'space-copy-1',
      typeId: 'projects',
      name: 'Harborview Hotel',
      abstractStorageId: 'drive-copy-1',
    };

    // Seed Bob's space:space-copy-1 cache entry too (simulating lookup-options / space cache)
    const seedBobSpaceTag = () => {
      cacheStore.set('user:bob:extra-space-entry', { ok: true }, {
        ttlMs: 60_000,
        tags: ['space:space-copy-1'],
      });
    };

    // 1. Bob warms discovery cache
    await wiring.getPerRequestService({ principalKey: 'user:bob' }).resolveLog(space);
    seedBobSpaceTag();
    expect(searchFiles).toHaveBeenCalledTimes(1);

    // 2. Alice copyLog returns { created: false } -> must NOT invalidate Bob's cache
    const aliceNoopCtx: WorkspaceExecutionContext = { principalKey: 'user:alice' };
    const aliceNoopPort = await wiring.createUiProcessDocumentLogPort(aliceNoopCtx);
    const noopResult = await aliceNoopPort.copyLog(space);
    expect(noopResult.created).toBe(false);
    expect(getCacheSession(aliceNoopCtx).getSummary().invalidatedTagsCount).toBe(0);
    expect(cacheStore.get('user:bob:extra-space-entry')).toBeDefined();

    // Bob still hits warm cache
    await wiring.getPerRequestService({ principalKey: 'user:bob' }).resolveLog(space);
    expect(searchFiles).toHaveBeenCalledTimes(2); // 1 for Bob warm + 1 for Alice resolveLog

    // 3. Carol copyLog fails before writes start -> must NOT invalidate Bob's cache
    const carolPreFailCtx: WorkspaceExecutionContext = { principalKey: 'user:carol' };
    const carolPreFailPort = await wiring.createUiProcessDocumentLogPort(carolPreFailCtx);
    await expect(carolPreFailPort.copyLog(space)).rejects.toThrow('Drive 503 during resolveLog');
    expect(getCacheSession(carolPreFailCtx).getSummary().invalidatedTagsCount).toBe(0);
    expect(cacheStore.get('user:bob:extra-space-entry')).toBeDefined();

    // Bob still hits warm cache
    await wiring.getPerRequestService({ principalKey: 'user:bob' }).resolveLog(space);
    expect(searchFiles).toHaveBeenCalledTimes(3);

    // 4. Dave copyLog starts writes (ensureFolderPath succeeds, copyFile throws) -> MUST invalidate
    const daveMidFailCtx: WorkspaceExecutionContext = { principalKey: 'user:dave' };
    const daveMidFailPort = await wiring.createUiProcessDocumentLogPort(daveMidFailCtx);
    await expect(daveMidFailPort.copyLog(space)).rejects.toThrow('Drive 500 during copyFile');
    expect(getCacheSession(daveMidFailCtx).getSummary().invalidatedTagPrefixes).toEqual(
      expect.arrayContaining(['space:', 'discovery:'])
    );
    expect(cacheStore.get('user:bob:extra-space-entry')).toBeUndefined();

    // Bob's discovery cache was invalidated, so he must re-fetch (searchFiles call #5)
    await wiring.getPerRequestService({ principalKey: 'user:bob' }).resolveLog(space);
    seedBobSpaceTag();
    expect(searchFiles).toHaveBeenCalledTimes(5);

    // 5. Alice copyLog succeeds (created: true) -> MUST invalidate
    const aliceSuccessCtx: WorkspaceExecutionContext = { principalKey: 'user:alice' };
    const aliceSuccessPort = await wiring.createUiProcessDocumentLogPort(aliceSuccessCtx);
    const createdResult = await aliceSuccessPort.copyLog(space);
    expect(createdResult.created).toBe(true);
    expect(getCacheSession(aliceSuccessCtx).getSummary().invalidatedTagPrefixes).toEqual(
      expect.arrayContaining(['space:', 'discovery:'])
    );
    expect(cacheStore.get('user:bob:extra-space-entry')).toBeUndefined();

    // Bob's discovery cache was invalidated, so he must re-fetch (searchFiles call #7)
    await wiring.getPerRequestService({ principalKey: 'user:bob' }).resolveLog(space);
    expect(searchFiles).toHaveBeenCalledTimes(7);
  });
});
