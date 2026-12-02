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
});
