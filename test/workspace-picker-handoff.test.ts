import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import nock from 'nock';
import { extractWorkspaceExecutionContext } from '../src/infrastructure/workspace-addon/context';
import { createUiProcessManagerWiring } from '../src/app/ui-process-manager.wiring';
import { replyWithUri } from './utils/nock-reply-helper';
import type { RawManifestProviderPort } from '../src/features/ui-process-manager/ports';
import type { DocumentService } from '../src/features/document/domain';
import type { DocumentSpaceService } from '../src/features/document-space/domain';

describe('Workspace Picker Handoff Integration (#513)', () => {
  const pickerConfig = {
    pickerUrl: 'https://picker.example.com',
    pickerEnv: 'dev' as const,
  };

  function createMinimalManifestProvider(): RawManifestProviderPort {
    return {
      getRawManifest: vi.fn().mockResolvedValue({
        version: '1.0',
        documentSpaces: {
          projects: {
            displayName: 'Projects',
            spaceSchema: {
              allowedDocumentTypes: ['submittal-arch'],
              defaultDocumentType: 'submittal-arch',
            },
          },
        },
        documentTypes: ['schemas/submittal.json'],
        workspaceConfig: {
          defaultDocumentSpaceType: 'projects',
          defaultDocumentType: 'submittal-arch',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'submittal-arch',
        name: 'Submittal (Arch)',
        maxSourceFiles: 5,
        documentSchema: {
          fields: [{ key: 'Title', type: 'string', label: 'Title' }],
        },
        documentUiSchema: {
          fields: { Title: { onChange: true } },
        },
      }),
    };
  }

  beforeEach(() => {
    nock.disableNetConnect();
    nock.cleanAll();
  });

  afterEach(() => {
    nock.cleanAll();
    nock.enableNetConnect();
  });

  it('skips Drive handoff queries when event only has gmail.accessToken (never uses Gmail token for Drive)', async () => {
    const driveScope = nock('https://www.googleapis.com')
      .get(/\/drive\/v3\/files/)
      .reply(500, { error: 'Should not be called' });

    const wiring = createUiProcessManagerWiring({
      manifestProvider: createMinimalManifestProvider(),
      pickerConfig,
      documentSpaceService: {
        getAllTypes: () => [
          {
            id: 'projects',
            displayName: 'Projects',
            spaceSchema: {
              allowedDocumentTypes: ['submittal-arch'],
              defaultDocumentType: 'submittal-arch',
            },
            storageConfig: { folderPath: 'Projects' },
          },
        ],
        getCollection: vi.fn().mockResolvedValue({
          spaces: [{ id: 'proj-1', name: 'Project Alpha', typeId: 'projects', abstractStorageId: 'proj-1' }],
        }),
      } as unknown as DocumentSpaceService,
      gmailPort: {
        getMessageAttachments: vi.fn().mockResolvedValue([]),
        getThreadMessages: vi.fn().mockResolvedValue([
          {
            id: 'msg-1',
            subject: 'Test',
            from: 'a@b.com',
            date: '2026-12-06',
            attachments: [{ id: 'att-1', title: 'Att.pdf', mimeType: 'application/pdf' }],
          },
        ]),
      },
    });

    const context = extractWorkspaceExecutionContext({
      hostApp: 'GMAIL',
      gmail: {
        messageId: 'msg-1',
        threadId: 'th-1',
        accessToken: 'ya29.gmail-only-token',
      },
    });

    await wiring.requestScopedWrapper.processUiEvent(context);

    expect(driveScope.isDone()).toBe(false);
  });

  it('consumes Drive handoff on reload, renders merged card with parameters.pickedFiles, persists across in-card actions, and submits mixed-origin processDocument', async () => {
    const handoffPayload = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      contextKey: 'drive:items:drv-host-1',
      files: [
        { id: 'up-1', name: 'UploadedSpec.pdf', mimeType: 'application/pdf', origin: 'uploaded' },
        { id: 'drv-pick-1', name: 'PickedDrawing.pdf', mimeType: 'application/pdf', origin: 'drive' },
      ],
    };

    const listScope = nock('https://www.googleapis.com', {
      reqheaders: { authorization: 'Bearer ya29.drive-oauth-token' },
    })
      .get('/drive/v3/files')
      .query(true)
      .reply(
        200,
        replyWithUri(() => ({
          files: [
            {
              id: 'handoff-file-1',
              name: 'picker-handoff-123.json',
              createdTime: new Date().toISOString(),
              size: String(JSON.stringify(handoffPayload).length),
            },
          ],
        }))
      );

    const downloadScope = nock('https://www.googleapis.com', {
      reqheaders: { authorization: 'Bearer ya29.drive-oauth-token' },
    })
      .get('/drive/v3/files/handoff-file-1')
      .query((q) => q.alt === 'media')
      .reply(200, JSON.stringify(handoffPayload), { 'content-type': 'application/json' });

    const trashScope = nock('https://www.googleapis.com', {
      reqheaders: { authorization: 'Bearer ya29.drive-oauth-token' },
    })
      .patch('/drive/v3/files/handoff-file-1', { trashed: true })
      .query(true)
      .reply(200, { id: 'handoff-file-1', trashed: true });

    const processDocumentMock = vi.fn().mockResolvedValue({
      success: true,
      completedStepCount: 1,
      stepResults: [],
      notices: [],
      errors: [],
    });

    const wiring = createUiProcessManagerWiring({
      manifestProvider: createMinimalManifestProvider(),
      pickerConfig,
      documentSpaceService: {
        getAllTypes: () => [
          {
            id: 'projects',
            displayName: 'Projects',
            spaceSchema: {
              allowedDocumentTypes: ['submittal-arch'],
              defaultDocumentType: 'submittal-arch',
            },
            storageConfig: { folderPath: 'Projects' },
          },
        ],
        getCollection: vi.fn().mockResolvedValue({
          spaces: [{ id: 'proj-1', name: 'Project Alpha', typeId: 'projects', abstractStorageId: 'proj-1' }],
        }),
      } as unknown as DocumentSpaceService,
      documentService: {
        processDocument: processDocumentMock,
      } as unknown as DocumentService,
    });

    // 1. Reload trigger consumes handoff
    const reloadContext = extractWorkspaceExecutionContext({
      hostApp: 'DRIVE',
      authorizationEventObject: { userOAuthToken: 'ya29.drive-oauth-token' },
      drive: {
        selectedItems: [{ id: 'drv-host-1', title: 'HostFile.pdf', mimeType: 'application/pdf' }],
      },
    });

    const reloadCard = (await wiring.requestScopedWrapper.processUiEvent(reloadContext)) as {
      action?: { navigations?: Array<{ pushCard?: { sections?: unknown[] } }> };
    };

    expect(listScope.isDone()).toBe(true);
    expect(downloadScope.isDone()).toBe(true);
    expect(trashScope.isDone()).toBe(true);

    const reloadJson = JSON.stringify(reloadCard);
    expect(reloadJson).toContain('UploadedSpec.pdf');
    expect(reloadJson).toContain('PickedDrawing.pdf');
    expect(reloadJson).toContain('HostFile.pdf');
    expect(reloadJson).toContain('pickedFiles');

    // 2. In-card action with parameters.pickedFiles does NOT query Drive handoff again
    const inCardContext = extractWorkspaceExecutionContext({
      hostApp: 'DRIVE',
      authorizationEventObject: { userOAuthToken: 'ya29.drive-oauth-token' },
      drive: {
        selectedItems: [{ id: 'drv-host-1', title: 'HostFile.pdf', mimeType: 'application/pdf' }],
      },
      commonEventObject: {
        parameters: {
          action: 'onFormChange',
          pickedFiles: JSON.stringify(handoffPayload.files),
        },
        formInputs: {
          SelectFiles: { stringInputs: { value: ['up-1', 'drv-pick-1', 'drv-host-1'] } },
          SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
          SelectDocumentSpace_projects: { stringInputs: { value: ['Project Alpha'] } },
          SelectDocumentType_projects: { stringInputs: { value: ['submittal-arch'] } },
        },
      },
    });

    const inCardRes = await wiring.requestScopedWrapper.processUiEvent(inCardContext);
    expect(JSON.stringify(inCardRes)).toContain('pickedFiles');

    // 3. processDocument submits mixed-origin sourceFiles
    const submitContext = extractWorkspaceExecutionContext({
      hostApp: 'DRIVE',
      authorizationEventObject: { userOAuthToken: 'ya29.drive-oauth-token' },
      drive: {
        selectedItems: [{ id: 'drv-host-1', title: 'HostFile.pdf', mimeType: 'application/pdf' }],
      },
      commonEventObject: {
        parameters: {
          action: 'processDocument',
          pickedFiles: JSON.stringify(handoffPayload.files),
        },
        formInputs: {
          SelectFiles: { stringInputs: { value: ['up-1', 'drv-pick-1', 'drv-host-1'] } },
          SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
          SelectDocumentSpace_projects: { stringInputs: { value: ['Project Alpha'] } },
          SelectDocumentType_projects: { stringInputs: { value: ['submittal-arch'] } },
        },
      },
    });

    await wiring.requestScopedWrapper.processUiEvent(submitContext);
    expect(processDocumentMock).toHaveBeenCalledTimes(1);
    expect(processDocumentMock.mock.calls[0][0].sourceFiles).toEqual([
      { id: 'up-1', name: 'UploadedSpec.pdf', mimeType: 'application/pdf', origin: 'uploaded' },
      { id: 'drv-pick-1', name: 'PickedDrawing.pdf', mimeType: 'application/pdf', origin: 'drive' },
      { id: 'drv-host-1', name: 'HostFile.pdf', mimeType: 'application/pdf', origin: 'drive' },
    ]);

    // 4. Refresh clears pickedFiles and does not query Drive handoff
    const refreshContext = extractWorkspaceExecutionContext({
      hostApp: 'DRIVE',
      authorizationEventObject: { userOAuthToken: 'ya29.drive-oauth-token' },
      drive: {
        selectedItems: [{ id: 'drv-host-1', title: 'HostFile.pdf', mimeType: 'application/pdf' }],
      },
      commonEventObject: {
        parameters: {
          action: 'refresh',
          pickedFiles: JSON.stringify(handoffPayload.files),
        },
      },
    });

    const refreshRes = await wiring.requestScopedWrapper.processUiEvent(refreshContext);
    const refreshJson = JSON.stringify(refreshRes);
    expect(refreshJson).not.toContain('UploadedSpec.pdf');
    expect(refreshJson).toContain('HostFile.pdf');

    // 5. Re-launching Picker replaces the prior batch upon onClose: 'RELOAD'
    const secondBatchPayload = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      contextKey: 'drive:items:drv-host-1',
      files: [
        { id: 'up-2', name: 'ReplacementBatch.pdf', mimeType: 'application/pdf', origin: 'uploaded' },
      ],
    };
    nock('https://www.googleapis.com')
      .get('/drive/v3/files')
      .query(true)
      .reply(200, {
        files: [
          {
            id: 'handoff-file-2',
            name: 'picker-handoff-456.json',
            createdTime: new Date().toISOString(),
            size: String(JSON.stringify(secondBatchPayload).length),
          },
        ],
      })
      .get('/drive/v3/files/handoff-file-2')
      .query((q) => q.alt === 'media')
      .reply(200, JSON.stringify(secondBatchPayload), { 'content-type': 'application/json' })
      .patch('/drive/v3/files/handoff-file-2', { trashed: true })
      .query(true)
      .reply(200, { id: 'handoff-file-2', trashed: true });

    const secondReloadRes = await wiring.requestScopedWrapper.processUiEvent(reloadContext);
    const secondReloadJson = JSON.stringify(secondReloadRes);
    expect(secondReloadJson).toContain('ReplacementBatch.pdf');
    expect(secondReloadJson).not.toContain('UploadedSpec.pdf');
  });
});
