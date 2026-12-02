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

  function buildApp(): AppInstance {
    return createApp({
      manifestProvider,
      authVerifier: mockAuthVerifier,
      userIdTokenVerifier: mockUserIdTokenVerifier,
      storageAdapter: mockStorageAdapter,
      driveService: mockDriveService,
      driveContextClient: mockDriveContextClient,
      documentService: mockDocumentService,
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
});
