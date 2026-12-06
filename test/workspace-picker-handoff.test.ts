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
      .query((q) => typeof q.q === 'string' && q.q.includes('picker-handoff'))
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
      )
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes('picker-staging'))
      .reply(200, { files: [] });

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
      .query((q) => typeof q.q === 'string' && q.q.includes('picker-handoff'))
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
      .reply(200, { id: 'handoff-file-2', trashed: true })
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes('picker-staging'))
      .reply(200, { files: [] });

    const secondReloadRes = await wiring.requestScopedWrapper.processUiEvent(reloadContext);
    const secondReloadJson = JSON.stringify(secondReloadRes);
    expect(secondReloadJson).toContain('ReplacementBatch.pdf');
    expect(secondReloadJson).not.toContain('UploadedSpec.pdf');
  });

  it('fails open with warning banner on oversized (> 1 MiB) and corrupt handoffs, and isolates concurrent-tab handoffs (#514)', async () => {
    const nowIso = new Date().toISOString();
    const expiredIso = new Date(Date.now() - 180_000).toISOString();

    const oversizedScope = nock('https://www.googleapis.com')
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes('picker-handoff'))
      .reply(200, {
        files: [
          { id: 'h-huge', name: 'huge.json', createdTime: nowIso, size: '2097152' },
        ],
      })
      .patch('/drive/v3/files/h-huge', { trashed: true })
      .query(true)
      .reply(200, { id: 'h-huge', trashed: true });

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
    });

    const driveContext = extractWorkspaceExecutionContext({
      hostApp: 'DRIVE',
      authorizationEventObject: { userOAuthToken: 'ya29.drive-oauth-token' },
      drive: {
        selectedItems: [{ id: 'drv-host-1', title: 'HostFile.pdf', mimeType: 'application/pdf' }],
      },
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const oversizedCard = await wiring.requestScopedWrapper.processUiEvent(driveContext);
      expect(oversizedScope.isDone()).toBe(true);
      const oversizedJson = JSON.stringify(oversizedCard);
      expect(oversizedJson).toContain('Could not load files from Picker — please try again');
      expect(oversizedJson).toContain('HostFile.pdf');

      // Concurrent-tab + expired + duplicate isolation
      const otherTabPayload = {
        schemaVersion: 1,
        createdAt: nowIso,
        contextKey: 'gmail:message:other-msg',
        files: [{ id: 'other-1', name: 'OtherTab.pdf', mimeType: 'application/pdf', origin: 'uploaded' }],
      };
      const matchingPayload = {
        schemaVersion: 1,
        createdAt: nowIso,
        contextKey: 'drive:items:drv-host-1',
        files: [{ id: 'match-1', name: 'MatchedTab.pdf', mimeType: 'application/pdf', origin: 'uploaded' }],
      };
      const duplicatePayload = {
        schemaVersion: 1,
        createdAt: nowIso,
        contextKey: 'drive:items:drv-host-1',
        files: [{ id: 'dup-1', name: 'DuplicateTab.pdf', mimeType: 'application/pdf', origin: 'uploaded' }],
      };

      const concurrentScope = nock('https://www.googleapis.com')
        .get('/drive/v3/files')
        .query((q) => typeof q.q === 'string' && q.q.includes('picker-handoff'))
        .reply(200, {
          files: [
            { id: 'h-expired', name: 'expired.json', createdTime: expiredIso, size: '100' },
            { id: 'h-other', name: 'other.json', createdTime: nowIso, size: '150' },
            { id: 'h-match', name: 'match.json', createdTime: nowIso, size: '150' },
            { id: 'h-dup', name: 'dup.json', createdTime: nowIso, size: '150' },
          ],
        })
        .patch('/drive/v3/files/h-expired', { trashed: true })
        .query(true)
        .reply(200, { id: 'h-expired', trashed: true })
        .get('/drive/v3/files/h-other')
        .query((q) => q.alt === 'media')
        .reply(200, JSON.stringify(otherTabPayload), { 'content-type': 'application/json' })
        .get('/drive/v3/files/h-match')
        .query((q) => q.alt === 'media')
        .reply(200, JSON.stringify(matchingPayload), { 'content-type': 'application/json' })
        .patch('/drive/v3/files/h-match', { trashed: true })
        .query(true)
        .reply(200, { id: 'h-match', trashed: true })
        .get('/drive/v3/files/h-dup')
        .query((q) => q.alt === 'media')
        .reply(200, JSON.stringify(duplicatePayload), { 'content-type': 'application/json' })
        .patch('/drive/v3/files/h-dup', { trashed: true })
        .query(true)
        .reply(200, { id: 'h-dup', trashed: true })
        .get('/drive/v3/files')
        .query((q) => typeof q.q === 'string' && q.q.includes('picker-staging'))
        .reply(200, { files: [] });

      const concurrentCard = await wiring.requestScopedWrapper.processUiEvent(driveContext);
      expect(concurrentScope.isDone()).toBe(true);
      const concurrentJson = JSON.stringify(concurrentCard);
      expect(concurrentJson).toContain('MatchedTab.pdf');
      expect(concurrentJson).not.toContain('OtherTab.pdf');
      expect(concurrentJson).not.toContain('DuplicateTab.pdf');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('caps oversized parameters.pickedFiles and runs 24h staging sweep excluding consumed files and drive-origin items (#514)', async () => {
    const nowIso = new Date().toISOString();
    const manyFiles = Array.from({ length: 28 }, (_, idx) => ({
      id: idx === 0 ? 'up-keep' : idx === 1 ? 'drv-keep' : `up-${idx}`,
      name: `File-${idx}.pdf`,
      mimeType: 'application/pdf',
      origin: idx === 1 ? ('drive' as const) : ('uploaded' as const),
    }));
    const handoffPayload = {
      schemaVersion: 1,
      createdAt: nowIso,
      contextKey: 'drive:items:drv-host-1',
      files: manyFiles,
    };

    const sweepScope = nock('https://www.googleapis.com')
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes('picker-handoff'))
      .reply(200, {
        files: [
          {
            id: 'handoff-sweep-1',
            name: 'picker-handoff-sweep.json',
            createdTime: nowIso,
            size: String(JSON.stringify(handoffPayload).length),
          },
        ],
      })
      .get('/drive/v3/files/handoff-sweep-1')
      .query((q) => q.alt === 'media')
      .reply(200, JSON.stringify(handoffPayload), { 'content-type': 'application/json' })
      .patch('/drive/v3/files/handoff-sweep-1', { trashed: true })
      .query(true)
      .reply(200, { id: 'handoff-sweep-1', trashed: true })
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes('picker-staging') && q.orderBy === 'createdTime asc')
      .reply(200, {
        files: [
          { id: 'canonical-staging', name: 'INC-IO Docs (Temp Staging - Dev)' },
          { id: 'duplicate-staging', name: 'INC-IO Docs (Temp Staging - Dev)' },
        ],
      })
      .get('/drive/v3/files')
      .query(
        (q) =>
          typeof q.q === 'string' &&
          q.q.includes("'canonical-staging' in parents") &&
          q.q.includes('createdTime <')
      )
      .reply(200, {
        files: [
          { id: 'stale-trash-1' },
          { id: 'up-keep' },
          { id: 'drv-keep' },
          { id: 'handoff-sweep-1' },
          { id: 'stale-trash-2' },
        ],
      })
      .patch('/drive/v3/files/stale-trash-1', { trashed: true })
      .query(true)
      .reply(200, { id: 'stale-trash-1', trashed: true })
      .patch('/drive/v3/files/stale-trash-2', { trashed: true })
      .query(true)
      .reply(200, { id: 'stale-trash-2', trashed: true });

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
    });

    const reloadContext = extractWorkspaceExecutionContext({
      hostApp: 'DRIVE',
      authorizationEventObject: { userOAuthToken: 'ya29.drive-oauth-token' },
      drive: {
        selectedItems: [{ id: 'drv-host-1', title: 'HostFile.pdf', mimeType: 'application/pdf' }],
      },
    });

    const card = await wiring.requestScopedWrapper.processUiEvent(reloadContext);
    expect(sweepScope.isDone()).toBe(true);
    const cardJson = JSON.stringify(card);
    expect(cardJson).toContain(
      'Only the first subset of picked files was kept to stay within Workspace Add-on payload limits.'
    );
    expect(cardJson).toContain('File-24.pdf');
    expect(cardJson).not.toContain('File-25.pdf');
  });
});
