import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OAuth2Client } from 'google-auth-library';
import { createApp, type AppInstance } from '../../src/app/server';
import { AppManifestProvider } from '../../src/infrastructure/manifest/app-manifest-provider';
import { GoogleDriveClient } from '../../src/infrastructure/drive/drive-client';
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
import { injectWorkspaceRequest } from './utils/workspace-request';

describe('Workspace Addon Live API Cache E2E (DocumentSpace tracer bullet)', () => {
  let mockAuthVerifier: WorkspaceAuthVerifierPort;
  let mockUserIdTokenVerifier: WorkspaceUserIdTokenVerifierPort;
  let mockStorageAdapter: DocumentSpaceStoragePort;
  let mockDriveService: DriveServicePort;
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
      driveContextClient: {
        getFile: (fileId: string) => mockDriveService.getFile(fileId),
        listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
      },
      documentService: mockDocumentService,
      ...(cacheTelemetryLogger !== undefined ? { cacheTelemetryLogger } : {}),
    });
  }

  function buildDriveSelectedPayload(options: { userIdToken?: string; userOAuthToken: string }) {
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
});
