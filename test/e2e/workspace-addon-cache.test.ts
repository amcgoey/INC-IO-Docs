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

  function buildApp(): AppInstance {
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
      folders: [{ id: 'f-1', name: '1 Admin' }, { id: 'f-2', name: 'Communication' }, { id: 'f-3', name: 'Acme Corp' }],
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
