import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OAuth2Client } from 'google-auth-library';
import { PDFDocument } from 'pdf-lib';
import { createApp, type AppInstance } from '../../src/app/server';
import { createAppCacheWiring } from '../../src/app/cache.wiring';
import { createDocumentLogWiring } from '../../src/app/document-log.wiring';
import { wireWorkspaceAddonRoutes } from '../../src/app/workspace-addon.wiring';
import { createHttpServer } from '../../src/infrastructure/http';
import { AppManifestProvider } from '../../src/infrastructure/manifest/app-manifest-provider';
import {
  GoogleDriveClient,
  GoogleDriveFileTooLargeError,
} from '../../src/infrastructure/drive/drive-client';
import { GoogleSheetsClient } from '../../src/infrastructure/sheets';
import { GoogleGmailClient } from '../../src/infrastructure/gmail/gmail-client';
import { GoogleDocsClient } from '../../src/infrastructure/docs';
import { PdfProcessor } from '../../src/infrastructure/pdf/pdf-processor';
import { PdfCorruptedError, PdfEncryptionError } from '../../src/infrastructure/pdf/errors';
type MockGmailSdk = NonNullable<ConstructorParameters<typeof GoogleGmailClient>[0]>['gmail'];
import type {
  WorkspaceAuthVerifierPort,
  WorkspaceUserIdTokenVerifierPort,
} from '../../src/infrastructure/workspace-addon/api';
import type { DocumentSpaceStoragePort } from '../../src/features/document-space/ports';
import type { DriveServicePort, DocumentServicePort } from '../../src/features/document/ports';
import {
  CacheTelemetryLogger,
  type CacheTelemetryLogEntry,
} from '../../src/infrastructure/cache/cache-telemetry';
import type { DriveSourceContextClientPort } from '../../src/features/source-parser/ports';
import { injectWorkspaceRequest } from './utils/workspace-request';

describe('Workspace Addon Live API Cache E2E (DocumentSpace + SourceParser)', () => {
  let mockAuthVerifier: WorkspaceAuthVerifierPort;
  let mockUserIdTokenVerifier: WorkspaceUserIdTokenVerifierPort;
  let mockStorageAdapter: DocumentSpaceStoragePort;
  let mockDriveService: DriveServicePort;
  let mockDriveContextClient: DriveSourceContextClientPort;
  let mockDocumentService: DocumentServicePort & {
    initialize: ReturnType<typeof vi.fn>;
  };
  let manifestProvider: AppManifestProvider;

  function buildApp(cacheTelemetryLogger?: CacheTelemetryLogger): AppInstance {
    return createApp({
      manifestProvider,
      authVerifier: mockAuthVerifier,
      userIdTokenVerifier: mockUserIdTokenVerifier,
      storageAdapter: mockStorageAdapter,
      driveService: mockDriveService,
      driveContextClient: mockDriveContextClient,
      documentService: mockDocumentService,
      ...(cacheTelemetryLogger !== undefined ? { cacheTelemetryLogger } : {}),
    });
  }

  function buildDriveSelectedPayload(options: {
    userIdToken?: string;
    userOAuthToken: string;
    action?: string;
  }) {
    return {
      authorizationEventObject: {
        userOAuthToken: options.userOAuthToken,
        ...(options.userIdToken !== undefined ? { userIdToken: options.userIdToken } : {}),
      },
      drive: {
        selectedItems: [
          {
            id: 'drive-file-001',
            title: 'Q4_Strategy_Plan.pdf',
            mimeType: 'application/pdf',
          },
        ],
      },
      ...(options.action !== undefined
        ? {
            commonEventObject: {
              parameters: {
                action: options.action,
              },
            },
          }
        : {}),
    };
  }

  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.spyOn(
      GoogleDriveClient.prototype as unknown as { executeWithRetry: () => unknown },
      'executeWithRetry'
    ).mockImplementation(() => {
      throw new Error('Unexpected network call via GoogleDriveClient.executeWithRetry');
    });
    vi.spyOn(GoogleDriveClient.prototype, 'listFolders').mockResolvedValue({ folders: [] });
    vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation(async () => {
      throw new Error('Unexpected network call via OAuth2Client.verifyIdToken');
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('Unexpected network call via globalThis.fetch');
    });

    mockAuthVerifier = {
      verifyToken: vi.fn().mockResolvedValue({
        isValid: true,
        payload: { email: 'system@example.com', sub: 'system-agent' },
      }),
    };

    mockUserIdTokenVerifier = {
      verifyUserIdToken: vi.fn().mockImplementation(async (token: string) => {
        if (token === 'token-alice') {
          return { isValid: true, sub: 'alice-sub', aud: 'test-client-id' };
        }
        if (token === 'token-bob') {
          return { isValid: true, sub: 'bob-sub', aud: 'test-client-id' };
        }
        return { isValid: false, error: 'Invalid userIdToken' };
      }),
    };

    mockStorageAdapter = {
      fetchSpaces: vi.fn().mockImplementation(async (_config, typeId: string) => [
        {
          id: `space-${typeId}-1`,
          typeId,
          name: typeId === 'projects' ? 'Active Projects' : 'Client Proposals',
          abstractStorageId: `folder-${typeId}-1`,
        },
      ]),
      resolveStorageLocation: vi.fn().mockImplementation(async (abstractStorageId: string) => ({
        provider: 'google_drive',
        abstractStorageId,
      })),
    };

    mockDriveService = {
      getFile: vi.fn().mockResolvedValue({ id: 'file-123', name: 'Invoice.pdf', parents: ['root'] }),
      findOrCreateFolder: vi.fn().mockResolvedValue({ id: 'folder-1', name: 'Unfiled', parents: ['root'] }),
      move: vi.fn().mockResolvedValue({ id: 'file-123', name: 'Invoice.pdf', parents: ['folder-1'] }),
      rename: vi.fn().mockResolvedValue({ id: 'file-123', name: 'Renamed.pdf', parents: ['root'] }),
      duplicate: vi.fn().mockResolvedValue({ id: 'file-123-copy', name: 'Invoice.pdf', parents: ['root'] }),
      searchFiles: vi.fn().mockResolvedValue([]),
      resolveFolderPath: vi.fn().mockResolvedValue({ id: 'resolved-folder-1', name: 'ResolvedFolder', parents: ['root'] }),
      downloadAsBuffer: vi.fn().mockResolvedValue(new Uint8Array()),
      saveBuffer: vi.fn().mockResolvedValue({ id: 'saved-1', name: 'Saved.pdf', parents: ['root'] }),
      uploadStream: vi.fn().mockResolvedValue({ id: 'stream-1', name: 'Streamed.pdf', parents: ['root'] }),
    };

    mockDriveContextClient = {
      getFile: vi.fn().mockResolvedValue({
        id: 'drive-file-001',
        name: 'Q4_Strategy_Plan.pdf',
        parents: ['drive-proj-1'],
        driveId: 'drive-proj-1',
      }),
      listSharedDrives: vi.fn().mockResolvedValue({
        drives: [{ id: 'drive-proj-1', name: 'Active Projects' }],
      }),
    };

    mockDocumentService = {
      initialize: vi.fn().mockResolvedValue(undefined),
      processDocument: vi.fn().mockResolvedValue({
        success: true,
        data: { type: 'communication-project', data: {} },
        activities: [],
        outputs: [],
      }),
    };

    const manifestPath = path.resolve(__dirname, '../../assets/manifest.json');
    manifestProvider = new AppManifestProvider({ manifestPath });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reuses DocumentSpace listings across warm interactive turns for the same verified user', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockStorageAdapter.fetchSpaces).mockClear();

    const firstTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-turn-1',
      }),
    });
    expect(firstTurn.statusCode).toBe(200);
    const callsAfterTurn1 = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;
    expect(callsAfterTurn1).toBeGreaterThan(0);

    const secondTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-turn-2',
      }),
    });
    expect(secondTurn.statusCode).toBe(200);
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBe(callsAfterTurn1);
  });

  it('isolates cached DocumentSpace listings across distinct verified users', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockStorageAdapter.fetchSpaces).mockClear();

    vi.mocked(mockStorageAdapter.fetchSpaces)
      .mockResolvedValueOnce([
        {
          id: 'space-alice-1',
          typeId: 'projects',
          name: 'Alice Secret Project',
          abstractStorageId: 'folder-alice-1',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'space-bob-1',
          typeId: 'projects',
          name: 'Bob Secret Project',
          abstractStorageId: 'folder-bob-1',
        },
      ]);

    const aliceTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice',
      }),
    });
    expect(aliceTurn.statusCode).toBe(200);
    expect(aliceTurn.payload).toContain('Alice Secret Project');
    const callsAfterAlice = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;

    const bobTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob',
      }),
    });
    expect(bobTurn.statusCode).toBe(200);
    expect(bobTurn.payload).toContain('Bob Secret Project');
    expect(bobTurn.payload).not.toContain('Alice Secret Project');
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBe(callsAfterAlice * 2);
  });

  it('bypasses Live API Cache when LIVE_API_CACHE_ENABLED=false', async () => {
    vi.stubEnv('LIVE_API_CACHE_ENABLED', 'false');
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockStorageAdapter.fetchSpaces).mockClear();

    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });
    const callsAfterTurn1 = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;

    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
      }),
    });
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBe(callsAfterTurn1 * 2);
  });

  it('passes through without caching when userIdToken is absent', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockStorageAdapter.fetchSpaces).mockClear();

    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userOAuthToken: 'ya29.no-id-token-1',
      }),
    });
    const callsAfterTurn1 = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;

    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userOAuthToken: 'ya29.no-id-token-2',
      }),
    });
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBe(callsAfterTurn1 * 2);
  });

  it('emits zero-PII INFO cache_turn_summary and opt-in DEBUG logs across normal and thrown turns', async () => {
    vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'inc-io-prod');
    vi.stubEnv('CACHE_DEBUG_LOGS', 'true');
    const captured: CacheTelemetryLogEntry[] = [];
    const telemetryLogger = new CacheTelemetryLogger({
      sink: (entry) => captured.push(entry),
    });

    const app = buildApp(telemetryLogger);
    await app.initialize();
    captured.length = 0;

    // Turn 1: cold miss with x-cloud-trace-context
    const turn1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: {
        authorization: 'Bearer valid-system-token',
        'x-cloud-trace-context': '105445aa7843bc8bf206b12000100000/1;o=1',
      },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-secret-oauth-1',
      }),
    });
    expect(turn1.statusCode).toBe(200);

    const turn1Summaries = captured.filter((e) => e.event === 'cache_turn_summary');
    expect(turn1Summaries).toHaveLength(1);
    expect(turn1Summaries[0]).toMatchObject({
      severity: 'INFO',
      event: 'cache_turn_summary',
      'logging.googleapis.com/trace': 'projects/inc-io-prod/traces/105445aa7843bc8bf206b12000100000',
      endpoint: '/workspace/drive-items-selected',
      actionName: null,
      cacheMode: 'enabled',
      invalidatedTagPrefixes: [],
      invalidatedTagsCount: 0,
    });
    if (turn1Summaries[0]?.event === 'cache_turn_summary') {
      expect(turn1Summaries[0].namespaces['document-space:spaces']?.misses).toBeGreaterThan(0);
      expect(turn1Summaries[0].store.entries).toBeGreaterThan(0);
      expect(turn1Summaries[0].store.bytes).toBeGreaterThan(0);
    }

    const turn1Debug = captured.filter((e) => e.event === 'cache_operation');
    expect(turn1Debug.length).toBeGreaterThan(0);
    for (const debugEntry of turn1Debug) {
      expect(Object.keys(debugEntry).sort()).toEqual([
        'entryBytes',
        'event',
        'loaderMs',
        'namespace',
        'outcome',
        'severity',
      ]);
    }

    // Turn 2: warm hit with GOOGLE_CLOUD_PROJECT unset (fallback to raw traceId)
    captured.length = 0;
    vi.stubEnv('GOOGLE_CLOUD_PROJECT', '');
    const turn2 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: {
        authorization: 'Bearer valid-system-token',
        'x-cloud-trace-context': 'rawtrace998877/2;o=1',
      },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-secret-oauth-2',
      }),
    });
    expect(turn2.statusCode).toBe(200);

    const turn2Summaries = captured.filter((e) => e.event === 'cache_turn_summary');
    expect(turn2Summaries).toHaveLength(1);
    expect(turn2Summaries[0]).toMatchObject({
      'logging.googleapis.com/trace': 'rawtrace998877',
      cacheMode: 'enabled',
    });
    if (turn2Summaries[0]?.event === 'cache_turn_summary') {
      expect(turn2Summaries[0].namespaces['document-space:spaces']?.hits).toBeGreaterThan(0);
      expect(turn2Summaries[0].namespaces['document-space:spaces']?.misses).toBe(0);
    }

    // Turn 3: thrown orchestrator / storage error still emits exactly one INFO cache_turn_summary via try/finally
    captured.length = 0;
    vi.mocked(mockStorageAdapter.fetchSpaces).mockRejectedValueOnce(new Error('Drive 503 outage'));
    const turn3 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: {
        authorization: 'Bearer valid-system-token',
        'x-cloud-trace-context': 'errortrace1122/3;o=1',
      },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-secret-oauth-3',
      }),
    });
    expect(turn3.statusCode).toBe(200);

    const turn3Summaries = captured.filter((e) => e.event === 'cache_turn_summary');
    expect(turn3Summaries).toHaveLength(1);
    if (turn3Summaries[0]?.event === 'cache_turn_summary') {
      expect(turn3Summaries[0].namespaces['document-space:spaces']?.errors).toBe(1);
    }

    // Turn 4: thrown orchestrator turn (when documentSpaceService throws during processUiEvent)
    // still emits exactly one INFO cache_turn_summary via try/finally
    captured.length = 0;
    const throwingApp = createApp({
      manifestProvider,
      authVerifier: mockAuthVerifier,
      userIdTokenVerifier: mockUserIdTokenVerifier,
      documentSpaceService: {
        initialize: vi.fn(),
        validateEndToEnd: vi.fn().mockResolvedValue([]),
        getAllTypes: () => {
          throw new Error('Unexpected orchestrator crash');
        },
        getCollection: vi.fn(),
      } as never,
      driveService: mockDriveService,
      driveContextClient: {
        getFile: (fileId: string) => mockDriveService.getFile(fileId),
        listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
      },
      documentService: mockDocumentService,
      cacheTelemetryLogger: telemetryLogger,
    });
    await throwingApp.initialize();
    const turn4 = await injectWorkspaceRequest(throwingApp.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: {
        authorization: 'Bearer valid-system-token',
        'x-cloud-trace-context': 'crashtrace4455/4;o=1',
      },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-crash',
      }),
    });
    expect(turn4.statusCode).toBe(200);
    expect(turn4.payload).toContain('Unexpected orchestrator crash');
    const turn4Summaries = captured.filter((e) => e.event === 'cache_turn_summary');
    expect(turn4Summaries).toHaveLength(1);
    expect(turn4Summaries[0]).toMatchObject({
      severity: 'INFO',
      event: 'cache_turn_summary',
      'logging.googleapis.com/trace': 'crashtrace4455',
      endpoint: '/workspace/drive-items-selected',
      cacheMode: 'enabled',
    });

    // Zero-PII & zero-token assertion across all emitted logs
    const serialized = JSON.stringify(captured);
    expect(serialized).not.toContain('alice-sub');
    expect(serialized).not.toContain('bob-sub');
    expect(serialized).not.toContain('token-alice');
    expect(serialized).not.toContain('token-bob');
    expect(serialized).not.toContain('ya29.');
    expect(serialized).not.toContain('Q4_Strategy_Plan.pdf');
    expect(serialized).not.toContain('Active Projects');
    expect(serialized).not.toContain('Client Proposals');
    expect(serialized).not.toContain('folder-projects-1');
  });

  it('bypasses cache once and writes through on Refresh without evicting teammates', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockStorageAdapter.fetchSpaces).mockClear();

    vi.mocked(mockStorageAdapter.fetchSpaces).mockImplementation(async (_config, typeId: string) => [
      {
        id: `space-${typeId}-v1`,
        typeId,
        name: `${typeId} v1`,
        abstractStorageId: `folder-${typeId}-v1`,
      },
    ]);

    // Warm Alice and Bob caches
    const aliceWarm = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });
    expect(aliceWarm.statusCode).toBe(200);
    expect(aliceWarm.payload).toContain('projects v1');

    const bobWarm = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-1',
      }),
    });
    expect(bobWarm.statusCode).toBe(200);
    expect(bobWarm.payload).toContain('projects v1');
    const callsAfterWarmup = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;

    // Upstream now returns v2
    vi.mocked(mockStorageAdapter.fetchSpaces).mockImplementation(async (_config, typeId: string) => [
      {
        id: `space-${typeId}-v2`,
        typeId,
        name: `${typeId} v2`,
        abstractStorageId: `folder-${typeId}-v2`,
      },
    ]);

    // Alice triggers Refresh -> bypasses cache and writes v2 through
    const aliceRefresh = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
        action: 'refresh',
      }),
    });
    expect(aliceRefresh.statusCode).toBe(200);
    expect(aliceRefresh.payload).toContain('projects v2');
    const callsAfterRefresh = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;
    expect(callsAfterRefresh).toBeGreaterThan(callsAfterWarmup);

    // Subsequent normal turn for Alice hits the written-through v2 cache (zero extra fetchSpaces calls)
    const aliceAfterRefresh = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-3',
      }),
    });
    expect(aliceAfterRefresh.statusCode).toBe(200);
    expect(aliceAfterRefresh.payload).toContain('projects v2');
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBe(callsAfterRefresh);

    // Bob's warm v1 cache was never evicted by Alice's Refresh
    const bobAfterAliceRefresh = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-2',
      }),
    });
    expect(bobAfterAliceRefresh.statusCode).toBe(200);
    expect(bobAfterAliceRefresh.payload).toContain('projects v1');
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBe(callsAfterRefresh);
  });

  it('bypasses cache once and writes through on Start Over', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockStorageAdapter.fetchSpaces).mockClear();

    vi.mocked(mockStorageAdapter.fetchSpaces).mockImplementation(async (_config, typeId: string) => [
      {
        id: `space-${typeId}-v1`,
        typeId,
        name: `${typeId} v1`,
        abstractStorageId: `folder-${typeId}-v1`,
      },
    ]);

    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });
    const callsAfterWarmup = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;

    vi.mocked(mockStorageAdapter.fetchSpaces).mockImplementation(async (_config, typeId: string) => [
      {
        id: `space-${typeId}-v2`,
        typeId,
        name: `${typeId} v2`,
        abstractStorageId: `folder-${typeId}-v2`,
      },
    ]);

    const startOverTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
        action: 'startOver',
      }),
    });
    expect(startOverTurn.statusCode).toBe(200);
    expect(startOverTurn.payload).toContain('projects v2');
    const callsAfterStartOver = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;
    expect(callsAfterStartOver).toBeGreaterThan(callsAfterWarmup);

    const followUpTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-3',
      }),
    });
    expect(followUpTurn.statusCode).toBe(200);
    expect(followUpTurn.payload).toContain('projects v2');
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBe(callsAfterStartOver);
  });

  it('preserves warm cache when Refresh encounters a transient upstream error', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockStorageAdapter.fetchSpaces).mockClear();

    vi.mocked(mockStorageAdapter.fetchSpaces).mockImplementation(async (_config, typeId: string) => [
      {
        id: `space-${typeId}-warm`,
        typeId,
        name: `${typeId} warm`,
        abstractStorageId: `folder-${typeId}-warm`,
      },
    ]);

    const warmTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });
    expect(warmTurn.statusCode).toBe(200);
    expect(warmTurn.payload).toContain('projects warm');
    const callsAfterWarmup = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;

    vi.mocked(mockStorageAdapter.fetchSpaces).mockRejectedValue(
      new Error('503 Service Unavailable')
    );

    const failedRefresh = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
        action: 'refresh',
      }),
    });
    expect(failedRefresh.statusCode).toBe(200);
    expect(failedRefresh.payload).not.toContain('projects warm');
    const callsAfterFailedRefresh = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;
    expect(callsAfterFailedRefresh).toBeGreaterThan(callsAfterWarmup);

    // Subsequent normal turn still serves Alice's preserved warm cache without hitting fetchSpaces
    const recoveryTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-3',
      }),
    });
    expect(recoveryTurn.statusCode).toBe(200);
    expect(recoveryTurn.payload).toContain('projects warm');
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBe(
      callsAfterFailedRefresh
    );
  });

  it('deletes stale entry when Refresh returns an oversized payload exceeding 2 MiB', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockStorageAdapter.fetchSpaces).mockClear();

    vi.mocked(mockStorageAdapter.fetchSpaces).mockImplementation(async (_config, typeId: string) => [
      {
        id: `space-${typeId}-stale`,
        typeId,
        name: `${typeId} stale`,
        abstractStorageId: `folder-${typeId}-stale`,
      },
    ]);

    const warmTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });
    expect(warmTurn.statusCode).toBe(200);
    expect(warmTurn.payload).toContain('projects stale');

    // Refresh returns an oversized (> 2 MiB) space list
    const hugeName = 'X'.repeat(2 * 1024 * 1024 + 64);
    vi.mocked(mockStorageAdapter.fetchSpaces).mockImplementation(async (_config, typeId: string) => [
      {
        id: `space-${typeId}-huge`,
        typeId,
        name: hugeName,
        abstractStorageId: `folder-${typeId}-huge`,
      },
    ]);

    const oversizedRefresh = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
        action: 'refresh',
      }),
    });
    expect(oversizedRefresh.statusCode).toBe(200);
    const callsAfterOversizedRefresh = vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length;

    // Because stale entry was deleted and oversized value was not cached, next turn fetches fresh v3
    vi.mocked(mockStorageAdapter.fetchSpaces).mockImplementation(async (_config, typeId: string) => [
      {
        id: `space-${typeId}-v3`,
        typeId,
        name: `${typeId} v3`,
        abstractStorageId: `folder-${typeId}-v3`,
      },
    ]);

    const nextTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-3',
      }),
    });
    expect(nextTurn.statusCode).toBe(200);
    expect(nextTurn.payload).toContain('projects v3');
    expect(vi.mocked(mockStorageAdapter.fetchSpaces).mock.calls.length).toBeGreaterThan(
      callsAfterOversizedRefresh
    );
  });

  it('reuses SourceParser Drive metadata and Shared Drive lists across warm turns per verified user', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockDriveContextClient.getFile).mockClear();
    vi.mocked(mockDriveContextClient.listSharedDrives!).mockClear();

    const firstTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-turn-1',
      }),
    });
    expect(firstTurn.statusCode).toBe(200);
    const getFileCallsAfterTurn1 = vi.mocked(mockDriveContextClient.getFile).mock.calls.length;
    const listDrivesCallsAfterTurn1 = vi.mocked(mockDriveContextClient.listSharedDrives!).mock.calls.length;
    expect(getFileCallsAfterTurn1).toBeGreaterThan(0);
    expect(listDrivesCallsAfterTurn1).toBeGreaterThan(0);

    const secondTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-turn-2',
      }),
    });
    expect(secondTurn.statusCode).toBe(200);
    expect(vi.mocked(mockDriveContextClient.getFile).mock.calls.length).toBe(getFileCallsAfterTurn1);
    expect(vi.mocked(mockDriveContextClient.listSharedDrives!).mock.calls.length).toBe(
      listDrivesCallsAfterTurn1
    );

    // Distinct verified user (Bob) cannot hit Alice's SourceParser cache entries
    const bobTurn = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-turn-1',
      }),
    });
    expect(bobTurn.statusCode).toBe(200);
    expect(vi.mocked(mockDriveContextClient.getFile).mock.calls.length).toBe(
      getFileCallsAfterTurn1 * 2
    );
    expect(vi.mocked(mockDriveContextClient.listSharedDrives!).mock.calls.length).toBe(
      listDrivesCallsAfterTurn1 * 2
    );
  });

  it('bypasses SourceParser Live API Cache when userIdToken is absent or LIVE_API_CACHE_ENABLED=false', async () => {
    const app = buildApp();
    await app.initialize();
    vi.mocked(mockDriveContextClient.getFile).mockClear();
    vi.mocked(mockDriveContextClient.listSharedDrives!).mockClear();

    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userOAuthToken: 'ya29.no-id-token-1',
      }),
    });
    const callsNoToken1 = vi.mocked(mockDriveContextClient.getFile).mock.calls.length;

    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userOAuthToken: 'ya29.no-id-token-2',
      }),
    });
    expect(vi.mocked(mockDriveContextClient.getFile).mock.calls.length).toBe(callsNoToken1 * 2);

    vi.stubEnv('LIVE_API_CACHE_ENABLED', 'false');
    const disabledApp = buildApp();
    await disabledApp.initialize();
    vi.mocked(mockDriveContextClient.getFile).mockClear();

    await injectWorkspaceRequest(disabledApp.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });
    const callsDisabled1 = vi.mocked(mockDriveContextClient.getFile).mock.calls.length;

    await injectWorkspaceRequest(disabledApp.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
      }),
    });
    expect(vi.mocked(mockDriveContextClient.getFile).mock.calls.length).toBe(callsDisabled1 * 2);
  });

  function buildSubmittalFormActionPayload(options: {
    userIdToken?: string;
    userOAuthToken: string;
    action?: string;
    item?: { id: string; title: string; mimeType: string };
  }) {
    const item = options.item ?? {
      id: 'drive-file-001',
      title: 'Submittal_01.pdf',
      mimeType: 'application/pdf',
    };
    return {
      authorizationEventObject: {
        userOAuthToken: options.userOAuthToken,
        ...(options.userIdToken !== undefined ? { userIdToken: options.userIdToken } : {}),
      },
      commonEventObject: {
        parameters: {
          action: options.action ?? 'onDocumentTypeChange',
        },
        formInputs: {
          SelectDocumentSpaceType: {
            stringInputs: { value: ['projects'] },
          },
          SelectDocumentSpace_projects: {
            stringInputs: { value: ['Active Projects'] },
          },
          SelectDocumentType_projects: {
            stringInputs: { value: ['submittal-arch'] },
          },
          SelectFiles: {
            stringInputs: { value: [item.id] },
          },
        },
      },
      drive: {
        selectedItems: [item],
      },
    };
  }

  it.each([
    { label: 'ok', setup: (spy: ReturnType<typeof vi.spyOn>, pdfBytes: Uint8Array) => {
      vi.spyOn(GoogleDriveClient.prototype, 'downloadFileMedia').mockResolvedValue(pdfBytes);
      return spy;
    } },
    { label: 'encrypted', setup: () => {
      vi.spyOn(GoogleDriveClient.prototype, 'downloadFileMedia').mockResolvedValue(new Uint8Array([1, 2, 3]));
      return vi.spyOn(PdfProcessor.prototype, 'extractFormData').mockRejectedValue(new PdfEncryptionError());
    } },
    { label: 'corrupted', setup: () => {
      vi.spyOn(GoogleDriveClient.prototype, 'downloadFileMedia').mockResolvedValue(new Uint8Array([1, 2, 3]));
      return vi.spyOn(PdfProcessor.prototype, 'extractFormData').mockRejectedValue(new PdfCorruptedError());
    } },
    { label: 'file_too_large', setup: () => {
      return vi.spyOn(GoogleDriveClient.prototype, 'downloadFileMedia').mockRejectedValue(
        new GoogleDriveFileTooLargeError('Too large', { maxBytes: 1024 })
      );
    } },
  ])('caches PDF form extraction $label outcomes for 2m across warm turns and isolates by user', async ({ label, setup }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));

    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const tf = doc.getForm().createTextField('Submittal Response');
    tf.addToPage(doc.getPage(0), { x: 10, y: 10, width: 100, height: 20 });
    tf.setText('No Exceptions Taken');
    const pdfBytes = await doc.save();

    vi.mocked(mockDriveContextClient.getFile).mockResolvedValue({
      id: `pdf-form-${label}`,
      name: `Submittal_${label}.pdf`,
      mimeType: 'application/pdf',
      parents: ['drive-proj-1'],
      driveId: 'drive-proj-1',
    });

    const downloadSpy = vi.spyOn(GoogleDriveClient.prototype, 'downloadFileMedia').mockResolvedValue(pdfBytes);
    const extractSpy = setup(vi.spyOn(PdfProcessor.prototype, 'extractFormData'), pdfBytes);

    const app = buildApp();
    await app.initialize();
    downloadSpy.mockClear();
    extractSpy.mockClear();

    const item = {
      id: `pdf-form-${label}`,
      title: `Submittal_${label}.pdf`,
      mimeType: 'application/pdf',
    };

    const alice1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
        item,
      }),
    });
    expect(alice1.statusCode).toBe(200);
    const callsAfterTurn1 = label === 'file_too_large' ? downloadSpy.mock.calls.length : extractSpy.mock.calls.length;
    expect(callsAfterTurn1).toBe(1);

    // Warm turn for Alice reuses cached outcome
    const alice2 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
        item,
      }),
    });
    expect(alice2.statusCode).toBe(200);
    expect(label === 'file_too_large' ? downloadSpy.mock.calls.length : extractSpy.mock.calls.length).toBe(1);

    // Bob is isolated
    const bob1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-1',
        item,
      }),
    });
    expect(bob1.statusCode).toBe(200);
    expect(label === 'file_too_large' ? downloadSpy.mock.calls.length : extractSpy.mock.calls.length).toBe(2);

    // TTL expires after 2 minutes (120_000 ms)
    vi.advanceTimersByTime(120_001);
    const alice3 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-3',
        item,
      }),
    });
    expect(alice3.statusCode).toBe(200);
    expect(label === 'file_too_large' ? downloadSpy.mock.calls.length : extractSpy.mock.calls.length).toBe(3);
  });

  it('caches Google Docs form extraction for 2m, never caches source_error or thrown errors, and preserves warm entry on source_error during Refresh', async () => {
    vi.mocked(mockDriveContextClient.getFile).mockResolvedValue({
      id: 'gdoc-form-1',
      name: 'Procore Submittal 01',
      mimeType: 'application/vnd.google-apps.document',
      parents: ['drive-proj-1'],
      driveId: 'drive-proj-1',
    });

    const getDocSpy = vi
      .spyOn(GoogleDocsClient.prototype, 'extractDocumentFormFields')
      .mockResolvedValueOnce({
        widgetCount: 1,
        fields: { 'Submittal Response': 'No Exceptions Taken' },
      })
      .mockRejectedValueOnce(new Error('Docs API 503')) // source_error during Refresh
      .mockRejectedValueOnce(new Error('Docs API 503')) // uncached source_error for Bob
      .mockResolvedValueOnce({
        widgetCount: 1,
        fields: { 'Submittal Response': 'No Exceptions Taken' },
      });

    const app = buildApp();
    await app.initialize();
    getDocSpy.mockClear();

    const gdocItem = {
      id: 'gdoc-form-1',
      title: 'Procore Submittal 01',
      mimeType: 'application/vnd.google-apps.document',
    };

    // 1. Alice warm turn 1 -> loads and caches
    const alice1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
        item: gdocItem,
      }),
    });
    expect(alice1.statusCode).toBe(200);
    expect(getDocSpy).toHaveBeenCalledTimes(1);

    // 2. Alice warm turn 2 -> hits cache
    const alice2 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
        item: gdocItem,
      }),
    });
    expect(alice2.statusCode).toBe(200);
    expect(getDocSpy).toHaveBeenCalledTimes(1);

    // 3. Alice Refresh returns source_error -> preserves warm entry via preserveOnBypassSkip
    const aliceRefresh = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-refresh',
        action: 'refresh',
        item: gdocItem,
      }),
    });
    expect(aliceRefresh.statusCode).toBe(200);
    expect(getDocSpy).toHaveBeenCalledTimes(2);

    // 4. Alice next normal turn still hits preserved warm entry!
    const aliceAfterRefreshErr = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-3',
        item: gdocItem,
      }),
    });
    expect(aliceAfterRefreshErr.statusCode).toBe(200);
    expect(getDocSpy).toHaveBeenCalledTimes(2);

    // 5. Bob gets source_error on turn 1 -> NOT cached, so Bob turn 2 retries
    const bob1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-1',
        item: gdocItem,
      }),
    });
    expect(bob1.statusCode).toBe(200);
    expect(getDocSpy).toHaveBeenCalledTimes(3);

    const bob2 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSubmittalFormActionPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-2',
        item: gdocItem,
      }),
    });
    expect(bob2.statusCode).toBe(200);
    expect(getDocSpy).toHaveBeenCalledTimes(4);
  });

  function buildSpaceSelectedActionPayload(options: {
    userIdToken?: string;
    userOAuthToken: string;
  }) {
    return {
      authorizationEventObject: {
        userOAuthToken: options.userOAuthToken,
        ...(options.userIdToken !== undefined ? { userIdToken: options.userIdToken } : {}),
      },
      commonEventObject: {
        parameters: {
          action: 'onSpaceChange',
        },
        formInputs: {
          SelectDocumentSpaceType: {
            stringInputs: { value: ['projects'] },
          },
          SelectDocumentSpace_projects: {
            stringInputs: { value: ['Active Projects'] },
          },
          SelectDocumentType_projects: {
            stringInputs: { value: ['communication-project'] },
          },
        },
      },
      drive: {
        selectedItems: [
          {
            id: 'drive-file-001',
            title: 'Q4_Strategy_Plan.pdf',
            mimeType: 'application/pdf',
          },
        ],
      },
    };
  }

  it('reuses LookupOptions Drive folder listings across warm turns and isolates across users', async () => {
    const app = buildApp();
    await app.initialize();
    const listFoldersSpy = vi.mocked(GoogleDriveClient.prototype.listFolders);
    listFoldersSpy.mockResolvedValue({
      folders: [
        { id: 'f-1', name: '1 Admin' },
        { id: 'f-2', name: 'Communication' },
        { id: 'f-3', name: 'Acme Corp' },
      ],
    });
    listFoldersSpy.mockClear();

    const aliceTurn1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSpaceSelectedActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });
    expect(aliceTurn1.statusCode).toBe(200);
    const callsAfterAliceTurn1 = listFoldersSpy.mock.calls.length;
    expect(callsAfterAliceTurn1).toBeGreaterThan(0);

    const aliceTurn2 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSpaceSelectedActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
      }),
    });
    expect(aliceTurn2.statusCode).toBe(200);
    expect(listFoldersSpy.mock.calls.length).toBe(callsAfterAliceTurn1);

    const bobTurn1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSpaceSelectedActionPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-1',
      }),
    });
    expect(bobTurn1.statusCode).toBe(200);
    expect(listFoldersSpy.mock.calls.length).toBe(callsAfterAliceTurn1 * 2);
  });

  function buildProcessDocumentActionPayload(options: {
    userIdToken: string;
    userOAuthToken: string;
  }) {
    return {
      authorizationEventObject: {
        userOAuthToken: options.userOAuthToken,
        userIdToken: options.userIdToken,
      },
      drive: {
        selectedItems: [
          {
            id: 'drive-file-001',
            title: 'Q4_Strategy_Plan.pdf',
            mimeType: 'application/pdf',
          },
        ],
      },
      commonEventObject: {
        parameters: {
          action: 'processDocument',
        },
        formInputs: {
          SelectDocumentSpaceType: {
            stringInputs: { value: ['projects'] },
          },
          SelectFiles: {
            stringInputs: { value: ['drive-file-001'] },
          },
          SelectDocumentSpace_projects: {
            stringInputs: { value: ['Active Projects'] },
          },
          SelectDocumentType_projects: {
            stringInputs: { value: ['Communication Project'] },
          },
          DocumentInfo_contact_communication_project: {
            stringInputs: { value: ['Acme Corp'] },
          },
          DocumentInfo_date_communication_project: {
            stringInputs: { value: ['260921'] },
          },
          DocumentInfo_direction_communication_project: {
            stringInputs: { value: ['IN'] },
          },
          DocumentInfo_description_communication_project: {
            stringInputs: { value: ['Cache Invalidation E2E'] },
          },
        },
      },
    };
  }

  async function warmAllDriveCachesForUser(
    app: AppInstance,
    listFoldersSpy: ReturnType<typeof vi.mocked<GoogleDriveClient['listFolders']>>,
    options: { userIdToken: string; userOAuthToken: string }
  ) {
    listFoldersSpy.mockResolvedValue({
      folders: [
        { id: 'f-1', name: '1 Admin' },
        { id: 'f-2', name: 'Communication' },
        { id: 'f-3', name: 'Acme Corp' },
      ],
    });
    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/drive-items-selected',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDriveSelectedPayload(options),
    });
    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildSpaceSelectedActionPayload(options),
    });
  }

  it('invalidates space-type, space, and file caches across all users on Workspace Addon processDocument success and partial failure', async () => {
    const entries: CacheTelemetryLogEntry[] = [];
    const logger = new CacheTelemetryLogger({
      enabled: true,
      sink: (entry) => entries.push(entry),
    });
    const app = buildApp(logger);
    await app.initialize();

    const listFoldersSpy = vi.mocked(GoogleDriveClient.prototype.listFolders);
    const fetchSpacesSpy = vi.mocked(mockStorageAdapter.fetchSpaces);
    const getFileSpy = vi.mocked(mockDriveContextClient.getFile);

    // Warm all 3 Drive tag families for both alice and bob
    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-alice',
      userOAuthToken: 'ya29.alice-1',
    });
    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-alice',
      userOAuthToken: 'ya29.alice-0',
    });
    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-1',
    });

    const fetchSpacesBeforeMutation = fetchSpacesSpy.mock.calls.length;
    const listFoldersBeforeMutation = listFoldersSpy.mock.calls.length;
    const getFileBeforeMutation = getFileSpy.mock.calls.length;

    // Confirm bob hits warm cache before mutation
    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-2',
    });
    expect(fetchSpacesSpy.mock.calls.length).toBe(fetchSpacesBeforeMutation);
    expect(listFoldersSpy.mock.calls.length).toBe(listFoldersBeforeMutation);
    expect(getFileSpy.mock.calls.length).toBe(getFileBeforeMutation);

    // 1. Success mutation by alice invalidates all 3 tag families instance-wide
    vi.mocked(mockDocumentService.processDocument).mockResolvedValueOnce({
      success: true,
      workflowName: 'file_communication',
      data: {
        type: 'communication-project',
        data: {},
        space: {
          id: 'space-projects-1',
          name: 'Active Projects',
          typeId: 'projects',
          abstractStorageId: 'folder-projects-1',
        },
        sourceFiles: [{ id: 'drive-file-001', origin: 'drive' }],
      },
      activities: [],
      outputs: [],
      stepResults: [
        {
          stepId: 'step1',
          activityType: 'MOVE_FILE',
          output: {
            success: true,
            files: [{ id: 'drive-file-001', name: 'Q4_Strategy_Plan.pdf' }],
          },
        },
      ],
      files: [{ id: 'drive-file-001', name: 'Q4_Strategy_Plan.pdf' }],
    });

    const processRes = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildProcessDocumentActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
      }),
    });
    expect(processRes.statusCode).toBe(200);

    const turnSummaries = entries.filter((e) => e.event === 'cache_turn_summary');
    const lastSummary = turnSummaries[turnSummaries.length - 1];
    expect(lastSummary).toMatchObject({
      event: 'cache_turn_summary',
      actionName: 'processDocument',
    });
    if (lastSummary?.event === 'cache_turn_summary') {
      expect(lastSummary.invalidatedTagPrefixes).toEqual(
        expect.arrayContaining(['space-type:', 'space:', 'file:'])
      );
      expect(lastSummary.invalidatedTagsCount).toBeGreaterThanOrEqual(4);
    }

    // Bob's next turn must miss all 3 tag families and re-fetch upstream
    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-3',
    });
    expect(fetchSpacesSpy.mock.calls.length).toBeGreaterThan(fetchSpacesBeforeMutation);
    expect(listFoldersSpy.mock.calls.length).toBeGreaterThan(listFoldersBeforeMutation);
    expect(getFileSpy.mock.calls.length).toBeGreaterThan(getFileBeforeMutation);

    // 2. Partial failure (success: false after Step 1 mutation) also invalidates bob's re-warmed cache
    const fetchSpacesBeforePartial = fetchSpacesSpy.mock.calls.length;
    const listFoldersBeforePartial = listFoldersSpy.mock.calls.length;
    const getFileBeforePartial = getFileSpy.mock.calls.length;

    vi.mocked(mockDocumentService.processDocument).mockResolvedValueOnce({
      success: false,
      errors: ['Step 2 log write failed'],
      workflowName: 'file_communication',
      stepResults: [
        {
          stepId: 'step1',
          activityType: 'MOVE_FILE',
          output: {
            success: true,
            files: [{ id: 'drive-file-001', name: 'Moved.pdf' }],
          },
        },
      ],
    });

    const partialRes = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildProcessDocumentActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-3',
      }),
    });
    expect(partialRes.statusCode).toBe(200);

    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-4',
    });
    expect(fetchSpacesSpy.mock.calls.length).toBeGreaterThan(fetchSpacesBeforePartial);
    expect(listFoldersSpy.mock.calls.length).toBeGreaterThan(listFoldersBeforePartial);
    expect(getFileSpy.mock.calls.length).toBeGreaterThan(getFileBeforePartial);
  });

  it('invalidates on post-dispatch throws and skips pre-workflow validation no-ops across Workspace Addon and POST /documents', async () => {
    const entries: CacheTelemetryLogEntry[] = [];
    const logger = new CacheTelemetryLogger({
      enabled: true,
      sink: (entry) => entries.push(entry),
    });
    const app = buildApp(logger);
    await app.initialize();

    const listFoldersSpy = vi.mocked(GoogleDriveClient.prototype.listFolders);
    const fetchSpacesSpy = vi.mocked(mockStorageAdapter.fetchSpaces);
    const getFileSpy = vi.mocked(mockDriveContextClient.getFile);

    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-alice',
      userOAuthToken: 'ya29.alice-0',
    });
    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-1',
    });

    const fetchSpacesWarm = fetchSpacesSpy.mock.calls.length;
    const listFoldersWarm = listFoldersSpy.mock.calls.length;
    const getFileWarm = getFileSpy.mock.calls.length;

    // 1. Pre-workflow validation no-op via Workspace Addon (no workflowName, no stepResults, no files)
    vi.mocked(mockDocumentService.processDocument).mockResolvedValueOnce({
      success: false,
      errors: ['Missing required field'],
    });
    await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildProcessDocumentActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });

    // Bob still gets cache hits
    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-2',
    });
    expect(fetchSpacesSpy.mock.calls.length).toBe(fetchSpacesWarm);
    expect(listFoldersSpy.mock.calls.length).toBe(listFoldersWarm);
    expect(getFileSpy.mock.calls.length).toBe(getFileWarm);
    expect(entries.filter((e) => e.event === 'cache_invalidation')).toHaveLength(0);

    // 2. Post-dispatch throw on injected options.documentService invalidates bob's cache
    vi.mocked(mockDocumentService.processDocument).mockRejectedValueOnce(
      new Error('Drive API 503 after file move')
    );
    const throwRes = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildProcessDocumentActionPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
      }),
    });
    expect(throwRes.statusCode).toBe(200);

    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-3',
    });
    expect(fetchSpacesSpy.mock.calls.length).toBeGreaterThan(fetchSpacesWarm);
    expect(listFoldersSpy.mock.calls.length).toBeGreaterThan(listFoldersWarm);
    expect(getFileSpy.mock.calls.length).toBeGreaterThan(getFileWarm);

    // 3. POST /documents with injected documentService emits INFO cache_invalidation log and invalidates bob
    const fetchSpacesBeforePost = fetchSpacesSpy.mock.calls.length;
    const listFoldersBeforePost = listFoldersSpy.mock.calls.length;
    const getFileBeforePost = getFileSpy.mock.calls.length;

    vi.mocked(mockDocumentService.processDocument).mockResolvedValueOnce({
      success: true,
      workflowName: 'file_communication',
      data: {
        type: 'communication-project',
        data: {},
        space: {
          id: 'space-projects-1',
          name: 'Active Projects',
          typeId: 'projects',
          abstractStorageId: 'folder-projects-1',
        },
        sourceFiles: [{ id: 'drive-file-001', origin: 'drive' }],
      },
      activities: [],
      outputs: [],
      files: [{ id: 'drive-file-001', name: 'Filed.pdf' }],
    });

    const postDocRes = await app.server.inject({
      method: 'POST',
      url: '/documents',
      payload: {
        type: 'communication-project',
        data: {},
        space: {
          id: 'space-projects-1',
          name: 'Active Projects',
          typeId: 'projects',
          abstractStorageId: 'folder-projects-1',
        },
        sourceFiles: [{ id: 'drive-file-001', origin: 'drive' }],
      },
    });
    expect(postDocRes.statusCode).toBe(200);

    const invalidationLogs = entries.filter((e) => e.event === 'cache_invalidation');
    expect(invalidationLogs).toHaveLength(1);
    expect(invalidationLogs[0]).toMatchObject({
      severity: 'INFO',
      event: 'cache_invalidation',
      source: 'POST /documents',
    });
    if (invalidationLogs[0]?.event === 'cache_invalidation') {
      expect(invalidationLogs[0].invalidatedTagPrefixes).toEqual(
        expect.arrayContaining(['space-type:', 'space:', 'file:'])
      );
      expect(invalidationLogs[0].evictedEntries).toBeGreaterThan(0);
    }

    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-4',
    });
    expect(fetchSpacesSpy.mock.calls.length).toBeGreaterThan(fetchSpacesBeforePost);
    expect(listFoldersSpy.mock.calls.length).toBeGreaterThan(listFoldersBeforePost);
    expect(getFileSpy.mock.calls.length).toBeGreaterThan(getFileBeforePost);
  });

  it('invalidates on factory-created DocumentService post-dispatch throw and skips pre-workflow validation no-op on POST /documents', async () => {
    const entries: CacheTelemetryLogEntry[] = [];
    const logger = new CacheTelemetryLogger({
      enabled: true,
      sink: (entry) => entries.push(entry),
    });

    const app = createApp({
      manifestProvider,
      authVerifier: mockAuthVerifier,
      userIdTokenVerifier: mockUserIdTokenVerifier,
      storageAdapter: mockStorageAdapter,
      driveService: mockDriveService,
      driveContextClient: mockDriveContextClient,
      cacheTelemetryLogger: logger,
    });
    await app.initialize();

    const listFoldersSpy = vi.mocked(GoogleDriveClient.prototype.listFolders);
    const fetchSpacesSpy = vi.mocked(mockStorageAdapter.fetchSpaces);
    const getFileSpy = vi.mocked(mockDriveContextClient.getFile);

    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-alice',
      userOAuthToken: 'ya29.alice-0',
    });
    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-1',
    });

    const fetchSpacesWarm = fetchSpacesSpy.mock.calls.length;
    const listFoldersWarm = listFoldersSpy.mock.calls.length;
    const getFileWarm = getFileSpy.mock.calls.length;

    // 1. Pre-workflow validation no-op on POST /documents (missing required fields)
    const invalidRes = await app.server.inject({
      method: 'POST',
      url: '/documents',
      payload: {
        type: 'communication-project',
        data: {},
        space: {
          id: 'space-projects-1',
          name: 'Active Projects',
          typeId: 'projects',
          abstractStorageId: 'folder-projects-1',
        },
        sourceFiles: [{ id: 'drive-file-001', origin: 'drive' }],
      },
    });
    expect(invalidRes.statusCode).toBe(400);
    expect(entries.filter((e) => e.event === 'cache_invalidation')).toHaveLength(0);

    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-2',
    });
    expect(fetchSpacesSpy.mock.calls.length).toBe(fetchSpacesWarm);
    expect(listFoldersSpy.mock.calls.length).toBe(listFoldersWarm);
    expect(getFileSpy.mock.calls.length).toBe(getFileWarm);

    // 2. Factory-created DocumentService executes activity dispatch and fails
    vi.mocked(mockDriveService.resolveFolderPath).mockRejectedValueOnce(
      new Error('Drive 500 during MOVE_FILE')
    );

    const validPayload = {
      type: 'communication-project',
      data: {
        contact: 'Acme Corp',
        date: '260921',
        direction: 'IN',
        description: 'Factory Invalidation',
      },
      space: {
        id: 'space-projects-1',
        name: 'Active Projects',
        typeId: 'projects',
        abstractStorageId: 'folder-projects-1',
      },
      sourceFiles: [{ id: 'drive-file-001', origin: 'drive' }],
    };

    const failedWorkflowRes = await app.server.inject({
      method: 'POST',
      url: '/documents?eventName=onSubmit',
      payload: validPayload,
    });
    expect(failedWorkflowRes.statusCode).toBe(400);
    expect(entries.filter((e) => e.event === 'cache_invalidation')).toHaveLength(1);

    await warmAllDriveCachesForUser(app, listFoldersSpy, {
      userIdToken: 'token-bob',
      userOAuthToken: 'ya29.bob-3',
    });
    expect(fetchSpacesSpy.mock.calls.length).toBeGreaterThan(fetchSpacesWarm);
    expect(listFoldersSpy.mock.calls.length).toBeGreaterThan(listFoldersWarm);
    expect(getFileSpy.mock.calls.length).toBeGreaterThan(getFileWarm);
  });

  function buildDocumentLogSpaceSelectedPayload(options: {
    userIdToken?: string;
    userOAuthToken: string;
    action?: string;
  }) {
    return {
      authorizationEventObject: {
        userOAuthToken: options.userOAuthToken,
        ...(options.userIdToken !== undefined ? { userIdToken: options.userIdToken } : {}),
      },
      commonEventObject: {
        parameters: {
          action: options.action ?? 'onSpaceChange',
        },
        formInputs: {
          SelectDocumentSpaceType: {
            stringInputs: { value: ['projects'] },
          },
          SelectDocumentSpace_projects: {
            stringInputs: { value: ['Active Projects'] },
          },
          SelectDocumentType_projects: {
            stringInputs: { value: ['submittal-arch'] },
          },
        },
      },
      drive: {
        selectedItems: [
          {
            id: 'drive-file-001',
            title: 'Q4_Strategy_Plan.pdf',
            mimeType: 'application/pdf',
          },
        ],
      },
    };
  }

  it('reuses DocumentLog Drive discovery (searchSpreadsheets, getFile, resolveFolderPath) across warm turns and isolates users', async () => {
    const app = buildApp();
    await app.initialize();

    const searchFilesSpy = vi
      .spyOn(GoogleDriveClient.prototype, 'searchFiles')
      .mockResolvedValue([
        { id: 'log-1', name: 'Project Document Log', parents: ['parent-1'] },
        { id: 'log-2', name: 'Project Document Log Archive', parents: ['parent-2'] },
      ]);
    const getFileSpy = vi
      .spyOn(GoogleDriveClient.prototype, 'getFile')
      .mockImplementation(async (fileId: string) => ({
        id: fileId,
        name: fileId === 'parent-1' ? 'Submittals' : 'Other',
        parents: ['folder-projects-1'],
      }));
    const resolveFolderPathSpy = vi
      .spyOn(GoogleDriveClient.prototype, 'resolveFolderPath')
      .mockResolvedValue({
        id: 'expected-folder-1',
        name: 'Submittals',
        parents: ['folder-projects-1'],
      });

    // Alice turn 1: warms discovery cache
    const aliceTurn1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDocumentLogSpaceSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-1',
      }),
    });
    expect(aliceTurn1.statusCode).toBe(200);
    const searchCallsTurn1 = searchFilesSpy.mock.calls.length;
    const getFileCallsTurn1 = getFileSpy.mock.calls.length;
    const resolveFolderCallsTurn1 = resolveFolderPathSpy.mock.calls.length;
    expect(searchCallsTurn1).toBeGreaterThan(0);
    expect(getFileCallsTurn1).toBeGreaterThan(0);
    expect(resolveFolderCallsTurn1).toBeGreaterThan(0);

    // Alice turn 2: warm hit (0 additional Drive discovery calls)
    const aliceTurn2 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDocumentLogSpaceSelectedPayload({
        userIdToken: 'token-alice',
        userOAuthToken: 'ya29.alice-2',
      }),
    });
    expect(aliceTurn2.statusCode).toBe(200);
    expect(searchFilesSpy.mock.calls.length).toBe(searchCallsTurn1);
    expect(getFileSpy.mock.calls.length).toBe(getFileCallsTurn1);
    expect(resolveFolderPathSpy.mock.calls.length).toBe(resolveFolderCallsTurn1);

    // Bob turn 1: isolated principalKey misses cache and queries Drive
    const bobTurn1 = await injectWorkspaceRequest(app.server, {
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-system-token' },
      payload: buildDocumentLogSpaceSelectedPayload({
        userIdToken: 'token-bob',
        userOAuthToken: 'ya29.bob-1',
      }),
    });
    expect(bobTurn1.statusCode).toBe(200);
    expect(searchFilesSpy.mock.calls.length).toBe(searchCallsTurn1 * 2);
    expect(getFileSpy.mock.calls.length).toBe(getFileCallsTurn1 * 2);
    expect(resolveFolderPathSpy.mock.calls.length).toBe(resolveFolderCallsTurn1 * 2);
  });

  it('negative-caches empty DocumentLog searchSpreadsheets results for 30s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    try {
      const app = buildApp();
      await app.initialize();

      const searchFilesSpy = vi
        .spyOn(GoogleDriveClient.prototype, 'searchFiles')
        .mockResolvedValue([]);

      const turn1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-1',
        }),
      });
      expect(turn1.statusCode).toBe(200);
      const callsTurn1 = searchFilesSpy.mock.calls.length;
      expect(callsTurn1).toBeGreaterThan(0);

      // Within 30s: negative cache hit
      vi.advanceTimersByTime(29_999);
      const turn2 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-2',
        }),
      });
      expect(turn2.statusCode).toBe(200);
      expect(searchFilesSpy.mock.calls.length).toBe(callsTurn1);

      // At 30s: negative cache expired, re-fetches
      vi.advanceTimersByTime(1);
      const turn3 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-3',
        }),
      });
      expect(turn3.statusCode).toBe(200);
      expect(searchFilesSpy.mock.calls.length).toBe(callsTurn1 * 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('caches DocumentLog Sheets readRows for 60s across warm turns and isolates users', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    try {
      const app = buildApp();
      await app.initialize();

      vi.spyOn(GoogleDriveClient.prototype, 'searchFiles').mockResolvedValue([
        { id: 'log-1', name: 'Project Document Log', parents: ['expected-folder-1'] },
      ]);
      vi.spyOn(GoogleDriveClient.prototype, 'getFile').mockResolvedValue({
        id: 'expected-folder-1',
        name: 'Submittals',
        parents: ['folder-projects-1'],
      });
      vi.spyOn(GoogleDriveClient.prototype, 'resolveFolderPath').mockResolvedValue({
        id: 'expected-folder-1',
        name: 'Submittals',
        parents: ['folder-projects-1'],
      });

      const readTableSpy = vi
        .spyOn(GoogleSheetsClient.prototype, 'readTable')
        .mockResolvedValue({
          headers: ['Spec Section', 'Title'],
          formulaColumns: [],
          rows: [{ rowNumber: 3, values: { 'Spec Section': '03 30 00', Title: 'Concrete' } }],
        });
      const readNamedRangesBatchSpy = vi
        .spyOn(GoogleSheetsClient.prototype, 'readNamedRangesBatch')
        .mockImplementation(async (req) => {
          const out: Record<
            string,
            { status: 'found'; values: string[][] }
          > = {};
          for (const target of req.targets) {
            out[target.key] = { status: 'found', values: [['A'], ['B']] };
          }
          return out;
        });

      const buildLogRowsPayload = (userIdToken: string, userOAuthToken: string) => {
        const base = buildDocumentLogSpaceSelectedPayload({ userIdToken, userOAuthToken });
        return {
          ...base,
          commonEventObject: {
            ...base.commonEventObject,
            formInputs: {
              ...base.commonEventObject.formInputs,
              section: { stringInputs: { value: ['03 30 00'] } },
              number: { stringInputs: { value: ['001'] } },
            },
          },
        };
      };

      const turn1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildLogRowsPayload('token-alice', 'ya29.alice-1'),
      });
      expect(turn1.statusCode).toBe(200);
      const tableCallsTurn1 = readTableSpy.mock.calls.length;
      const namedRangeCallsTurn1 = readNamedRangesBatchSpy.mock.calls.length;
      expect(tableCallsTurn1).toBeGreaterThanOrEqual(1);
      expect(namedRangeCallsTurn1).toBeGreaterThanOrEqual(1);

      // Warm turn 2 for Alice within 60s -> 0 Sheets reads
      vi.advanceTimersByTime(30_000);
      const turn2 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildLogRowsPayload('token-alice', 'ya29.alice-2'),
      });
      expect(turn2.statusCode).toBe(200);
      expect(readTableSpy.mock.calls.length).toBe(tableCallsTurn1);
      expect(readNamedRangesBatchSpy.mock.calls.length).toBe(namedRangeCallsTurn1);

      // Different user (Bob) -> misses Alice's cache
      const bobTurn1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildLogRowsPayload('token-bob', 'ya29.bob-1'),
      });
      expect(bobTurn1.statusCode).toBe(200);
      expect(readTableSpy.mock.calls.length).toBe(tableCallsTurn1 * 2);

      // At 60s: Alice's readRows (60s TTL) expires while readNamedRanges (120s TTL) stays warm
      vi.advanceTimersByTime(30_000);
      const turn3 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildLogRowsPayload('token-alice', 'ya29.alice-3'),
      });
      expect(turn3.statusCode).toBe(200);
      expect(readTableSpy.mock.calls.length).toBe(tableCallsTurn1 * 3);
      expect(readNamedRangesBatchSpy.mock.calls.length).toBe(namedRangeCallsTurn1 * 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('caches DocumentLog _Config readNamedRanges per target (120s found, 30s missing_range) with single-batch miss fetch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    try {
      const app = buildApp();
      await app.initialize();

      vi.spyOn(GoogleDriveClient.prototype, 'searchFiles').mockResolvedValue([
        { id: 'log-1', name: 'Project Document Log', parents: ['expected-folder-1'] },
      ]);
      vi.spyOn(GoogleDriveClient.prototype, 'getFile').mockResolvedValue({
        id: 'expected-folder-1',
        name: 'Submittals',
        parents: ['folder-projects-1'],
      });
      vi.spyOn(GoogleDriveClient.prototype, 'resolveFolderPath').mockResolvedValue({
        id: 'expected-folder-1',
        name: 'Submittals',
        parents: ['folder-projects-1'],
      });
      vi.spyOn(GoogleSheetsClient.prototype, 'readTable').mockResolvedValue({
        headers: ['Spec Section', 'Title'],
        formulaColumns: [],
        rows: [],
      });

      let firstTargetKey: string | undefined;
      const readNamedRangesBatchSpy = vi
        .spyOn(GoogleSheetsClient.prototype, 'readNamedRangesBatch')
        .mockImplementation(async (req) => {
          const out: Record<
            string,
            | { status: 'found'; values: string[][] }
            | { status: 'missing_range'; errorMessage: string }
          > = {};
          for (const [idx, target] of req.targets.entries()) {
            if (firstTargetKey === undefined && idx === 0) {
              firstTargetKey = target.key;
            }
            if (target.key === firstTargetKey && readNamedRangesBatchSpy.mock.calls.length === 1) {
              out[target.key] = {
                status: 'missing_range',
                errorMessage: 'Named range missing',
              };
            } else {
              out[target.key] = { status: 'found', values: [['Option 1']] };
            }
          }
          return out;
        });

      // Turn 1: warms 1 missing_range (30s) and remaining found (120s)
      const turn1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-1',
        }),
      });
      expect(turn1.statusCode).toBe(200);
      expect(readNamedRangesBatchSpy).toHaveBeenCalledTimes(1);
      const totalTargetsCount = readNamedRangesBatchSpy.mock.calls[0]![0].targets.length;
      expect(totalTargetsCount).toBeGreaterThanOrEqual(2);

      // At 29s: both found and missing_range targets are still cached
      vi.advanceTimersByTime(29_000);
      const turn2 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-2',
        }),
      });
      expect(turn2.statusCode).toBe(200);
      expect(readNamedRangesBatchSpy).toHaveBeenCalledTimes(1);

      // At 30s: only the negative missing_range target expired -> single-batch fetch with only that 1 target
      vi.advanceTimersByTime(1_000);
      const turn3 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-3',
        }),
      });
      expect(turn3.statusCode).toBe(200);
      expect(readNamedRangesBatchSpy).toHaveBeenCalledTimes(2);
      expect(readNamedRangesBatchSpy.mock.calls[1]![0].targets).toHaveLength(1);
      expect(readNamedRangesBatchSpy.mock.calls[1]![0].targets[0]!.key).toBe(firstTargetKey);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('Gmail Label Map Live API Cache (#479)', () => {
    function buildGmailPayload(options: {
      userIdToken: string;
      userOAuthToken: string;
      messageId: string;
      threadId: string;
      action?: string;
    }) {
      return {
        authorizationEventObject: {
          userOAuthToken: options.userOAuthToken,
          userIdToken: options.userIdToken,
        },
        gmail: {
          messageId: options.messageId,
          threadId: options.threadId,
          accessToken: options.userOAuthToken,
        },
        ...(options.action !== undefined
          ? {
              commonEventObject: {
                parameters: {
                  action: options.action,
                },
              },
            }
          : {}),
      };
    }

    it('caches Gmail label map per principalKey across warm turns and isolates between users', async () => {
      const mockLabelsList = vi.fn().mockResolvedValue({
        data: {
          labels: [{ id: 'Label_1', name: 'Projects/123 Main St/Submittals' }],
        },
      });
      const mockThreadsGet = vi.fn().mockImplementation(async ({ id }: { id: string }) => ({
        data: {
          id,
          messages: [
            {
              id: `msg-for-${id}`,
              threadId: id,
              labelIds: ['Label_1', 'INBOX'],
            },
          ],
        },
      }));

      const mockGmail = {
        users: {
          threads: { get: mockThreadsGet },
          messages: { get: vi.fn().mockResolvedValue({ data: { id: 'msg-fallback', labelIds: ['INBOX'] } }) },
          labels: { list: mockLabelsList },
        },
      } as unknown as MockGmailSdk;
      const gmailClient = new GoogleGmailClient({
        gmail: mockGmail,
        retryOptions: { maxRetries: 0 },
      });
      vi.spyOn(
        gmailClient as unknown as { getGmail: () => MockGmailSdk },
        'getGmail'
      ).mockReturnValue(mockGmail);

      const entries: CacheTelemetryLogEntry[] = [];
      const telemetryLogger = new CacheTelemetryLogger({
        sink: (entry) => entries.push(entry),
      });
      const app = createApp({
        manifestProvider,
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: mockDriveContextClient,
        documentService: mockDocumentService,
        gmailClient,
        cacheTelemetryLogger: telemetryLogger,
      });
      await app.initialize();

      // Turn 1 (Alice): miss -> calls users.labels.list once
      const alice1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-1',
          messageId: 'msg-for-th-alice-1',
          threadId: 'th-alice-1',
        }),
      });
      expect(alice1.statusCode).toBe(200);
      expect(mockLabelsList).toHaveBeenCalledTimes(1);

      // Turn 2 (Alice, different thread): warm hit -> 0 additional users.labels.list calls
      const alice2 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-2',
          messageId: 'msg-for-th-alice-2',
          threadId: 'th-alice-2',
        }),
      });
      expect(alice2.statusCode).toBe(200);
      expect(mockLabelsList).toHaveBeenCalledTimes(1);

      const aliceSummaries = entries.filter((e) => e.event === 'cache_turn_summary');
      expect(aliceSummaries[1]?.namespaces['gmail']).toEqual(
        expect.objectContaining({ hits: 1, misses: 1 })
      );

      // Turn 3 (Bob): isolated principalKey -> calls users.labels.list for Bob
      const bob1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-bob',
          userOAuthToken: 'ya29.bob-1',
          messageId: 'msg-for-th-bob-1',
          threadId: 'th-bob-1',
        }),
      });
      expect(bob1.statusCode).toBe(200);
      expect(mockLabelsList).toHaveBeenCalledTimes(2);
    });

    it('skips users.labels.list when Gmail thread contains only system labels', async () => {
      const mockLabelsList = vi.fn();
      const mockThreadsGet = vi.fn().mockResolvedValue({
        data: {
          id: 'th-sys-only',
          messages: [
            {
              id: 'msg-sys-only',
              threadId: 'th-sys-only',
              labelIds: ['INBOX', 'UNREAD'],
            },
          ],
        },
      });

      const mockGmail = {
        users: {
          threads: { get: mockThreadsGet },
          messages: { get: vi.fn().mockResolvedValue({ data: { id: 'msg-fallback', labelIds: ['INBOX'] } }) },
          labels: { list: mockLabelsList },
        },
      } as unknown as MockGmailSdk;
      const gmailClient = new GoogleGmailClient({
        gmail: mockGmail,
        retryOptions: { maxRetries: 0 },
      });
      vi.spyOn(
        gmailClient as unknown as { getGmail: () => MockGmailSdk },
        'getGmail'
      ).mockReturnValue(mockGmail);

      const app = createApp({
        manifestProvider,
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: mockDriveContextClient,
        documentService: mockDocumentService,
        gmailClient,
      });
      await app.initialize();

      const res = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-sys',
          messageId: 'msg-sys-only',
          threadId: 'th-sys-only',
        }),
      });
      expect(res.statusCode).toBe(200);
      expect(mockLabelsList).not.toHaveBeenCalled();
    });

    it('handles labels.list failure non-fatally without caching the error', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const mockLabelsList = vi
        .fn()
        .mockRejectedValueOnce(new Error('Transient labels outage'))
        .mockResolvedValueOnce({
          data: {
            labels: [{ id: 'Label_1', name: 'Projects/Recovered' }],
          },
        });
      const mockThreadsGet = vi.fn().mockImplementation(async ({ id }: { id: string }) => ({
        data: {
          id,
          messages: [
            {
              id: `msg-for-${id}`,
              threadId: id,
              labelIds: ['Label_1', 'INBOX'],
            },
          ],
        },
      }));

      const mockGmail = {
        users: {
          threads: { get: mockThreadsGet },
          messages: { get: vi.fn().mockResolvedValue({ data: { id: 'msg-fallback', labelIds: ['INBOX'] } }) },
          labels: { list: mockLabelsList },
        },
      } as unknown as MockGmailSdk;
      const gmailClient = new GoogleGmailClient({
        gmail: mockGmail,
        retryOptions: { maxRetries: 0 },
      });
      vi.spyOn(
        gmailClient as unknown as { getGmail: () => MockGmailSdk },
        'getGmail'
      ).mockReturnValue(mockGmail);

      const app = createApp({
        manifestProvider,
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: mockDriveContextClient,
        documentService: mockDocumentService,
        gmailClient,
      });
      await app.initialize();

      const failedLabelsTurn = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-err-1',
          messageId: 'msg-for-th-err-1',
          threadId: 'th-err-1',
        }),
      });
      expect(failedLabelsTurn.statusCode).toBe(200);
      expect(mockLabelsList).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalled();

      // Next turn retries labels.list because the error was not cached
      const recoveredTurn = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-err-2',
          messageId: 'msg-for-th-err-2',
          threadId: 'th-err-2',
        }),
      });
      expect(recoveredTurn.statusCode).toBe(200);
      expect(mockLabelsList).toHaveBeenCalledTimes(2);
      warnSpy.mockRestore();
    });

    it('caches Gmail threads and message details per principalKey, bypasses on Refresh/Start Over, preserves warm entries on error, and isolates users', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const mockThreadsGet = vi
        .fn()
        .mockResolvedValueOnce({
          data: {
            id: 'th-shared',
            messages: [
              {
                id: 'msg-th-1',
                threadId: 'th-shared',
                labelIds: ['INBOX'],
                payload: { headers: [{ name: 'Subject', value: 'Alice Warm Thread' }] },
              },
            ],
          },
        })
        .mockResolvedValueOnce({
          data: {
            id: 'th-shared',
            messages: [
              {
                id: 'msg-th-1',
                threadId: 'th-shared',
                labelIds: ['INBOX'],
                payload: { headers: [{ name: 'Subject', value: 'Alice Refreshed Thread' }] },
              },
            ],
          },
        })
        .mockRejectedValueOnce(new Error('Upstream Gmail 503 on Start Over'))
        .mockResolvedValueOnce({
          data: {
            id: 'th-shared',
            messages: [
              {
                id: 'msg-th-1',
                threadId: 'th-shared',
                labelIds: ['INBOX'],
                payload: { headers: [{ name: 'Subject', value: 'Bob Thread' }] },
              },
            ],
          },
        });

      const mockMessagesGet = vi
        .fn()
        .mockResolvedValueOnce({
          data: {
            id: 'msg-direct-1',
            labelIds: ['INBOX'],
            payload: { headers: [{ name: 'Subject', value: 'Alice Direct Warm' }] },
          },
        })
        .mockResolvedValueOnce({
          data: {
            id: 'msg-direct-1',
            labelIds: ['INBOX'],
            payload: { headers: [{ name: 'Subject', value: 'Alice Direct Refreshed' }] },
          },
        })
        .mockResolvedValueOnce({
          data: {
            id: 'msg-direct-1',
            labelIds: ['INBOX'],
            payload: { headers: [{ name: 'Subject', value: 'Bob Direct' }] },
          },
        });

      const mockGmail = {
        users: {
          threads: { get: mockThreadsGet },
          messages: { get: mockMessagesGet },
          labels: { list: vi.fn().mockResolvedValue({ data: { labels: [] } }) },
        },
      } as unknown as MockGmailSdk;
      const gmailClient = new GoogleGmailClient({
        gmail: mockGmail,
        retryOptions: { maxRetries: 0 },
      });
      vi.spyOn(
        gmailClient as unknown as { getGmail: () => MockGmailSdk },
        'getGmail'
      ).mockReturnValue(mockGmail);

      const app = createApp({
        manifestProvider,
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: mockDriveContextClient,
        documentService: mockDocumentService,
        gmailClient,
      });
      await app.initialize();

      // 1. Alice thread warm-up + warm hit
      const th1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-1',
          messageId: 'msg-th-1',
          threadId: 'th-shared',
        }),
      });
      expect(th1.statusCode).toBe(200);
      expect(mockThreadsGet).toHaveBeenCalledTimes(1);

      const th2 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-2',
          messageId: 'msg-th-1',
          threadId: 'th-shared',
        }),
      });
      expect(th2.statusCode).toBe(200);
      expect(mockThreadsGet).toHaveBeenCalledTimes(1);

      // 2. Refresh bypasses cache without skipCache
      const thRefresh = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-3',
          messageId: 'msg-th-1',
          threadId: 'th-shared',
          action: 'refresh',
        }),
      });
      expect(thRefresh.statusCode).toBe(200);
      expect(mockThreadsGet).toHaveBeenCalledTimes(2);

      // 3. Start Over bypass fails -> error not cached, warm entry preserved
      const thStartOverErr = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-4',
          messageId: 'msg-th-1',
          threadId: 'th-shared',
          action: 'startOver',
        }),
      });
      expect(thStartOverErr.statusCode).toBe(200);
      expect(mockThreadsGet).toHaveBeenCalledTimes(3);

      const thStillWarm = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-5',
          messageId: 'msg-th-1',
          threadId: 'th-shared',
        }),
      });
      expect(thStillWarm.statusCode).toBe(200);
      expect(mockThreadsGet).toHaveBeenCalledTimes(3);

      // 4. Bob is isolated by principalKey on same threadId
      const bobTh = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildGmailPayload({
          userIdToken: 'token-bob',
          userOAuthToken: 'ya29.bob-1',
          messageId: 'msg-th-1',
          threadId: 'th-shared',
        }),
      });
      expect(bobTh.statusCode).toBe(200);
      expect(mockThreadsGet).toHaveBeenCalledTimes(4);

      // 5. Direct message details (no threadId): warm hit, refresh bypass, Bob isolation
      mockMessagesGet.mockClear();
      const buildDirectPayload = (opts: { userIdToken: string; userOAuthToken: string; action?: string }) => ({
        authorizationEventObject: {
          userOAuthToken: opts.userOAuthToken,
          userIdToken: opts.userIdToken,
        },
        gmail: {
          messageId: 'msg-direct-1',
          accessToken: opts.userOAuthToken,
        },
        ...(opts.action !== undefined
          ? { commonEventObject: { parameters: { action: opts.action } } }
          : {}),
      });

      expect((await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDirectPayload({ userIdToken: 'token-alice', userOAuthToken: 'ya29.a1' }),
      })).statusCode).toBe(200);
      expect((await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDirectPayload({ userIdToken: 'token-alice', userOAuthToken: 'ya29.a2' }),
      })).statusCode).toBe(200);
      expect(mockMessagesGet).toHaveBeenCalledTimes(1);

      expect((await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDirectPayload({ userIdToken: 'token-alice', userOAuthToken: 'ya29.a3', action: 'refresh' }),
      })).statusCode).toBe(200);
      expect(mockMessagesGet).toHaveBeenCalledTimes(2);

      expect((await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDirectPayload({ userIdToken: 'token-bob', userOAuthToken: 'ya29.b1' }),
      })).statusCode).toBe(200);
      expect(mockMessagesGet).toHaveBeenCalledTimes(3);

      warnSpy.mockRestore();
    });
  });

  describe('DocumentLog driven-port mutation invalidation (#482)', () => {
    it('WRITE_LOG (insertRow) invalidates log:<spreadsheetId> across all users on success and failure', async () => {
      const entries: CacheTelemetryLogEntry[] = [];
      const logger = new CacheTelemetryLogger({
        enabled: true,
        sink: (entry) => entries.push(entry),
      });

      const app = createApp({
        manifestProvider,
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: mockDriveContextClient,
        cacheTelemetryLogger: logger,
      });
      await app.initialize();

      vi.spyOn(GoogleDriveClient.prototype, 'searchFiles').mockResolvedValue([
        { id: 'log-e2e-1', name: 'Active Projects Document Log', parents: ['expected-folder-1'] },
      ]);
      vi.spyOn(GoogleDriveClient.prototype, 'getFile').mockResolvedValue({
        id: 'expected-folder-1',
        name: '1 Admin',
        parents: ['folder-projects-1'],
      });
      vi.spyOn(GoogleDriveClient.prototype, 'resolveFolderPath').mockResolvedValue({
        id: 'expected-folder-1',
        name: '1 Admin',
        parents: ['folder-projects-1'],
      });

      const readTableSpy = vi
        .spyOn(GoogleSheetsClient.prototype, 'readTable')
        .mockResolvedValue({
          headers: ['Status', 'Section', 'Number', 'Revision', 'Title', 'Date', 'Contact', 'Action'],
          formulaColumns: [],
          rows: [],
        });
      const readNamedRangesBatchSpy = vi
        .spyOn(GoogleSheetsClient.prototype, 'readNamedRangesBatch')
        .mockImplementation(async (req) => {
          const out: Record<string, { status: 'found'; values: string[][] }> = {};
          for (const target of req.targets) {
            if (target.rangeName === 'Options_Submittal_Arch_Statuses') {
              out[target.key] = { status: 'found', values: [['Status'], ['Open'], ['---']] };
            } else if (target.rangeName === 'Options_Submittal_Arch_Contacts') {
              out[target.key] = {
                status: 'found',
                values: [['Key', 'Name'], ['PMG', 'Pavarini McGovern'], ['---']],
              };
            } else if (target.rangeName === 'Options_Submittal_Arch_Actions') {
              out[target.key] = {
                status: 'found',
                values: [['Key', 'Name', 'Order', 'Suffix'], ['APP', 'Approved', '2', 'APP'], ['---']],
              };
            } else if (target.rangeName === 'Options_Submittal_Arch_CSI_Divisions') {
              out[target.key] = {
                status: 'found',
                values: [['Division Number', 'Division Folder'], ['07', '07 - Thermal and Moisture Protection'], ['---']],
              };
            } else {
              out[target.key] = { status: 'found', values: [['Key', 'Name'], ['A', 'B'], ['---']] };
            }
          }
          return out;
        });
      const insertIntoGroupedListSpy = vi
        .spyOn(GoogleSheetsClient.prototype, 'insertIntoGroupedList')
        .mockResolvedValueOnce({ rowNumber: 8, action: 'inserted', sheetId: 1 })
        .mockRejectedValueOnce(new Error('Sheets 500 during WRITE_LOG'));

      const buildBobWarmPayload = (userOAuthToken: string) => {
        const base = buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-bob',
          userOAuthToken,
        });
        return {
          ...base,
          commonEventObject: {
            ...base.commonEventObject,
            formInputs: {
              ...base.commonEventObject.formInputs,
              section: { stringInputs: { value: ['03 30 00'] } },
              number: { stringInputs: { value: ['001'] } },
            },
          },
        };
      };

      // Bob warms readRows + readNamedRanges via onSpaceChange
      const bobWarm = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildBobWarmPayload('ya29.bob-1'),
      });
      expect(bobWarm.statusCode).toBe(200);
      const readTableWarmCount = readTableSpy.mock.calls.length;
      expect(readTableWarmCount).toBeGreaterThan(0);

      // Confirm Bob hits warm cache before Alice writes
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildBobWarmPayload('ya29.bob-2'),
      });
      expect(readTableSpy.mock.calls.length).toBe(readTableWarmCount);

      // Alice triggers WRITE_LOG via POST /documents?eventName=onSubmit
      const writePayload = {
        type: 'submittal-arch',
        data: {
          status: 'Open',
          section: '071200',
          number: '001',
          revision: '0',
          title: 'Waterproofing',
          date: '260204',
          contact: 'PMG',
          action: 'APP',
        },
        space: {
          id: 'space-projects-1',
          name: 'Active Projects',
          typeId: 'projects',
          abstractStorageId: 'folder-projects-1',
        },
        sourceFiles: [{ id: 'drive-file-001', name: 'Spec.pdf', origin: 'drive' }],
      };
      const aliceWrite = await app.server.inject({
        method: 'POST',
        url: '/documents?eventName=onSubmit',
        payload: writePayload,
      });
      expect(aliceWrite.statusCode).toBe(200);
      expect(insertIntoGroupedListSpy).toHaveBeenCalledTimes(1);

      // Bob's next turn must miss readRows and re-fetch
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildBobWarmPayload('ya29.bob-3'),
      });
      expect(readTableSpy.mock.calls.length).toBeGreaterThan(readTableWarmCount);
      const readTableAfterSuccess = readTableSpy.mock.calls.length;

      // Failed WRITE_LOG also invalidates via try/finally
      const aliceFailedWrite = await app.server.inject({
        method: 'POST',
        url: '/documents?eventName=onSubmit',
        payload: writePayload,
      });
      expect(aliceFailedWrite.statusCode).toBe(400);
      expect(insertIntoGroupedListSpy).toHaveBeenCalledTimes(2);

      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildBobWarmPayload('ya29.bob-4'),
      });
      expect(readTableSpy.mock.calls.length).toBeGreaterThan(readTableAfterSuccess);
      expect(readNamedRangesBatchSpy).toBeDefined();
    });

    it('copyDocumentLog skips invalidation on created:false and pre-write failure, and invalidates across users once writes start', async () => {
      const entries: CacheTelemetryLogEntry[] = [];
      const logger = new CacheTelemetryLogger({
        enabled: true,
        sink: (entry) => entries.push(entry),
      });
      const app = buildApp(logger);
      await app.initialize();

      let searchMode: 'existing' | 'throw' | 'missing' | 'created' = 'existing';
      const searchFilesSpy = vi
        .spyOn(GoogleDriveClient.prototype, 'searchFiles')
        .mockImplementation(async () => {
          if (searchMode === 'throw') {
            throw new Error('Drive 503 pre-write');
          }
          if (searchMode === 'missing') {
            return [];
          }
          if (searchMode === 'created') {
            return [
              { id: 'log-copy-2', name: 'Active Projects Document Log', parents: ['expected-folder-1'] },
            ];
          }
          return [
            { id: 'log-copy-1', name: 'Active Projects Document Log', parents: ['expected-folder-1'] },
          ];
        });

      vi.spyOn(GoogleDriveClient.prototype, 'getFile').mockResolvedValue({
        id: 'expected-folder-1',
        name: '1 Admin',
        parents: ['folder-projects-1'],
      });
      vi.spyOn(GoogleDriveClient.prototype, 'resolveFolderPath').mockResolvedValue({
        id: 'expected-folder-1',
        name: '1 Admin',
        parents: ['folder-projects-1'],
      });
      vi.spyOn(GoogleDriveClient.prototype, 'ensureFolderPath').mockResolvedValue({
        id: 'expected-folder-1',
        name: '1 Admin',
        parents: ['folder-projects-1'],
      });
      vi.spyOn(GoogleDriveClient.prototype, 'duplicate')
        .mockRejectedValueOnce(new Error('Drive 500 during copyFile'))
        .mockResolvedValueOnce({
          id: 'log-copy-2',
          name: 'Active Projects Document Log',
          parents: ['expected-folder-1'],
        });
      vi.spyOn(GoogleSheetsClient.prototype, 'readTable').mockResolvedValue({
        headers: ['Status', 'Section', 'Number', 'Revision', 'Title', 'Date', 'Contact', 'Action'],
        formulaColumns: [],
        rows: [],
      });
      vi.spyOn(GoogleSheetsClient.prototype, 'readNamedRangesBatch').mockResolvedValue({});

      // 1. Bob warms discovery
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-bob',
          userOAuthToken: 'ya29.bob-1',
        }),
      });
      expect(searchFilesSpy).toHaveBeenCalledTimes(1);

      // 2. Alice copyDocumentLog -> created: false -> must NOT invalidate Bob
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-1',
          action: 'copyDocumentLog',
        }),
      });
      expect(searchFilesSpy).toHaveBeenCalledTimes(2);

      // Bob still hits warm cache
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-bob',
          userOAuthToken: 'ya29.bob-2',
        }),
      });
      expect(searchFilesSpy).toHaveBeenCalledTimes(2);

      // 3. Carol copyDocumentLog -> pre-write failure -> must NOT invalidate Bob
      const baseVerify = mockUserIdTokenVerifier.verifyUserIdToken;
      mockUserIdTokenVerifier.verifyUserIdToken = vi.fn().mockImplementation(async (token: string) => {
        if (token === 'token-carol') return { isValid: true, sub: 'carol-sub', aud: 'test-client-id' };
        if (token === 'token-dave') return { isValid: true, sub: 'dave-sub', aud: 'test-client-id' };
        return baseVerify(token);
      });

      searchMode = 'throw';
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-carol',
          userOAuthToken: 'ya29.carol-1',
          action: 'copyDocumentLog',
        }),
      });
      const afterCarol = searchFilesSpy.mock.calls.length;

      // Bob still hits warm cache
      searchMode = 'existing';
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-bob',
          userOAuthToken: 'ya29.bob-3',
        }),
      });
      expect(searchFilesSpy).toHaveBeenCalledTimes(afterCarol);

      // 4. Dave copyDocumentLog -> mid-write failure -> MUST invalidate Bob
      searchMode = 'missing';
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-dave',
          userOAuthToken: 'ya29.dave-1',
          action: 'copyDocumentLog',
        }),
      });
      const afterDave = searchFilesSpy.mock.calls.length;

      // Bob's next turn misses and re-fetches
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-bob',
          userOAuthToken: 'ya29.bob-4',
        }),
      });
      expect(searchFilesSpy.mock.calls.length).toBeGreaterThan(afterDave);
      const afterBobRewarm = searchFilesSpy.mock.calls.length;

      // 5. Alice copyDocumentLog -> created: true -> MUST invalidate Bob
      searchMode = 'missing';
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-alice',
          userOAuthToken: 'ya29.alice-2',
          action: 'copyDocumentLog',
        }),
      });
      const afterAliceCreate = searchFilesSpy.mock.calls.length;

      // Bob's next turn misses and re-fetches
      searchMode = 'created';
      await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-system-token' },
        payload: buildDocumentLogSpaceSelectedPayload({
          userIdToken: 'token-bob',
          userOAuthToken: 'ya29.bob-5',
        }),
      });
      expect(searchFilesSpy.mock.calls.length).toBeGreaterThan(afterAliceCreate);
      expect(afterBobRewarm).toBeGreaterThan(afterDave);
    });

    it('writeLogBatch invalidates log:<spreadsheetId> across all users via workspace-addon wiring', async () => {
      const cacheWiring = createAppCacheWiring();
      const readTableSpy = vi
        .spyOn(GoogleSheetsClient.prototype, 'readTable')
        .mockResolvedValue({
          headers: ['Status', 'Section', 'Number', 'Revision', 'Title', 'Date', 'Contact', 'Action'],
          formulaColumns: [],
          rows: [],
        });
      vi.spyOn(GoogleSheetsClient.prototype, 'readNamedRangesBatch').mockResolvedValue({});
      vi.spyOn(GoogleSheetsClient.prototype, 'writeGroupedListBatch').mockResolvedValue({
        writtenRows: 1,
        groupCount: 1,
        sheetId: 12,
        firstRowNumber: 6,
        lastRowNumber: 6,
      });

      const docLogWiring = createDocumentLogWiring({
        manifestProvider,
        cacheStore: cacheWiring.store,
        getCacheSession: cacheWiring.getSession,
      });
      await docLogWiring.logSchemaRegistry.initialize();

      const server = createHttpServer();
      wireWorkspaceAddonRoutes({
        server,
        authVerifier: mockAuthVerifier,
        userIdTokenVerifier: mockUserIdTokenVerifier,
        manifestProvider,
        documentSpaceService: {
          getSpaceTypes: async () => [
            {
              id: 'projects',
              displayName: 'Projects',
              allowedDocumentTypes: ['submittal-arch'],
              storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
            },
          ],
          getSpacesByType: async () => [
            {
              id: 'space-projects-1',
              typeId: 'projects',
              name: 'Active Projects',
              abstractStorageId: 'folder-projects-1',
            },
          ],
        } as unknown as import('../../src/features/document-space/domain').DocumentSpaceService,
        documentLogWiring: docLogWiring,
        cacheStore: cacheWiring.store,
        cacheTelemetryLogger: cacheWiring.telemetryLogger,
        getCacheSession: cacheWiring.getSession,
      });

      // Warm Bob's readRows for log-batch-e2e
      await docLogWiring.getPerRequestService({ principalKey: 'user:bob-sub' }).readLog({
        documentTypeKey: 'submittal-arch',
        selectedLogId: 'log-batch-e2e',
      });
      expect(readTableSpy).toHaveBeenCalledTimes(1);

      // Warm hit for Bob
      await docLogWiring.getPerRequestService({ principalKey: 'user:bob-sub' }).readLog({
        documentTypeKey: 'submittal-arch',
        selectedLogId: 'log-batch-e2e',
      });
      expect(readTableSpy).toHaveBeenCalledTimes(1);

      // Admin bulk write invalidates log:log-batch-e2e
      await docLogWiring.documentLogBulkAdmin.writeLogBatch({
        documentTypeKey: 'submittal-arch',
        space: {
          id: 'space-projects-1',
          typeId: 'projects',
          name: 'Active Projects',
          abstractStorageId: 'folder-projects-1',
        },
        selectedLogId: 'log-batch-e2e',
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

      // Bob's next read must miss and re-fetch
      await docLogWiring.getPerRequestService({ principalKey: 'user:bob-sub' }).readLog({
        documentTypeKey: 'submittal-arch',
        selectedLogId: 'log-batch-e2e',
      });
      expect(readTableSpy).toHaveBeenCalledTimes(2);
      await server.stop();
    });
  });
});
