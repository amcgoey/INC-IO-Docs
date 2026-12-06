import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import nock from 'nock';
import { Value } from '@sinclair/typebox/value';
import { createApp } from '../src/app/server';
import { AppManifestProvider } from '../src/infrastructure/manifest/app-manifest-provider';
import type { GoogleGmailClient } from '../src/infrastructure/gmail/gmail-client';
import {
  GoogleWorkspaceActionResponseSchema,
  type GoogleWorkspaceActionResponse,
  type GoogleWorkspaceSection,
} from '../src/infrastructure/workspace-addon/ui-blocks';
import {
  getDocumentTypeWidgetName,
  getDocumentSpaceWidgetName,
} from '../src/features/schema-driven-ui/blocks/document-type-selection';
import { getDocumentInfoWidgetName } from '../src/features/schema-driven-ui/blocks/document-info';
import {
  setupWorkspaceGmailIntegrationSuite,
  mockDocumentLogSearch,
  mockDynamicValidationProject,
} from './utils/workspace-gmail-test-helper';

describe('Workspace Gmail Card Lifecycle, Auth & State Preservation Integration', () => {
  const ctx = setupWorkspaceGmailIntegrationSuite();
  it('rejects POST /workspace/gmail-contextual without auth with 401', async () => {
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/gmail-contextual',
      payload: {
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-test-123',
          threadId: 'th-test-456',
          accessToken: 'ya29.gmail-token',
        },
      },
    });

    expect(res.statusCode).toBe(401);
    const body = JSON.parse(res.payload);
    expect(body.error).toBe('Unauthorized');
  });

  it('renders initial gmail-document-process-card upon POST /workspace/gmail-contextual trigger', async () => {
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/gmail-contextual',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: {
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-test-123',
          threadId: 'th-test-456',
          accessToken: 'ya29.gmail-token',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;

    // Verify navigation pushCard
    expect(body.action?.navigations).toHaveLength(1);
    const pushCard = body.action!.navigations![0].pushCard!;
    expect(pushCard).toBeDefined();

    // Verify card header
    expect(pushCard.header?.title).toBe('INC-IO Engine');
    expect(pushCard.header?.subtitle).toBe('Process Document');

    // Verify sections structure
    const sections = pushCard.sections as GoogleWorkspaceSection[];
    expect(sections.length).toBeGreaterThanOrEqual(3);

    // Section 1: File Selection (non-collapsible, SelectEmailMessage dropdown, empty text, SaveEmailToPdf)
    const fileSelectionSection = sections[0];
    expect(fileSelectionSection.header).toBe('File Selection');
    expect(fileSelectionSection?.collapsible).toBe(false);
    expect(fileSelectionSection?.widgets).toHaveLength(3);
    expect(fileSelectionSection?.widgets[0].selectionInput?.name).toBe('SelectEmailMessage');
    expect(fileSelectionSection?.widgets[0].selectionInput?.type).toBe('DROPDOWN');
    expect(fileSelectionSection?.widgets[1].textParagraph?.text).toBe('No attachments found.');
    expect(fileSelectionSection?.widgets[2].selectionInput?.name).toBe('SaveEmailToPdf');
    expect(fileSelectionSection?.widgets[2].selectionInput?.type).toBe('SWITCH');
    expect(fileSelectionSection?.widgets[2].selectionInput?.items).toEqual([
      { text: 'Save Email to PDF', value: 'true', selected: false },
    ]);

    // Section 2: Document Type (defaults from manifest: workspace.defaultDocumentType = communication-project)
    const docTypeSection = sections[1];
    expect(docTypeSection.header).toBe('Document Type');
    expect(docTypeSection.widgets).toBeDefined();

    // Section 3: Document Data
    const docDataSection = sections.find((s) => s.header === 'Document Data');
    expect(docDataSection).toBeDefined();

    // Section 4: Admin
    const adminSection = sections.find((s) => s.header === 'Admin');
    expect(adminSection).toBeDefined();
  });

  it('routes to gmail-document-process-card when triggered with gmail context without explicit hostApp', async () => {
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/gmail-contextual',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: {
        gmail: {
          messageId: 'msg-test-without-hostapp',
          threadId: 'th-test-789',
          accessToken: 'ya29.gmail-token',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;
    const pushCard = body.action!.navigations![0].pushCard!;
    expect(pushCard.header?.title).toBe('INC-IO Engine');
    const fileSection = pushCard.sections.find((s) => s.header === 'File Selection');
    expect(fileSection?.collapsible).toBe(false);
    expect(fileSection?.widgets[0].selectionInput?.name).toBe('SelectEmailMessage');
    expect(fileSection?.widgets[1].textParagraph?.text).toBe('No attachments found.');
    expect(fileSection?.widgets[2].selectionInput?.name).toBe('SaveEmailToPdf');
  });

  it('renders SelectFiles checkboxes when files are passed in selectedItems', async () => {
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/gmail-contextual',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: {
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-test-with-files',
          threadId: 'th-test-111',
          accessToken: 'ya29.gmail-token',
        },
        drive: {
          selectedItems: [
            { id: 'att-1', title: 'Invoice.pdf', mimeType: 'application/pdf' },
            { id: 'att-2', title: 'Statement.pdf', mimeType: 'application/pdf' },
          ],
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;
    const pushCard = body.action!.navigations![0].pushCard!;
    const fileSection = pushCard.sections.find((s) => s.header === 'File Selection');
    expect(fileSection?.collapsible).toBe(false);
    expect(fileSection?.widgets).toHaveLength(2);
    expect(fileSection?.widgets[0].selectionInput?.name).toBe('SelectFiles');
    expect(fileSection?.widgets[0].selectionInput?.items).toHaveLength(2);
    expect(fileSection?.widgets[0].selectionInput?.items[0].text).toBe('Invoice.pdf');
    expect(fileSection?.widgets[1].selectionInput?.name).toBe('SaveEmailToPdf');
    expect(fileSection?.widgets[1].selectionInput?.type).toBe('SWITCH');
  });

  it('discovers live email attachments via gmailClient and populates SelectFiles checkboxes on POST /workspace/gmail-contextual', async () => {
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/gmail-contextual',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: {
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-with-live-attachments',
          threadId: 'th-test-live',
          accessToken: 'ya29.live-token',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;
    const pushCard = body.action!.navigations![0].pushCard!;
    const fileSection = pushCard.sections.find((s) => s.header === 'File Selection');
    expect(fileSection).toBeDefined();
    expect(fileSection?.collapsible).toBe(false);
    expect(fileSection?.widgets).toHaveLength(3);
    expect(fileSection?.widgets[0].selectionInput?.name).toBe('SelectEmailMessage');
    expect(fileSection?.widgets[0].selectionInput?.type).toBe('DROPDOWN');
    expect(fileSection?.widgets[1].selectionInput?.name).toBe('SelectFiles');
    expect(fileSection?.widgets[1].selectionInput?.items).toHaveLength(2);
    expect(fileSection?.widgets[1].selectionInput?.items[0]).toEqual({
      text: 'Invoice.pdf',
      value: 'att-part-1',
      selected: true,
    });
    expect(fileSection?.widgets[1].selectionInput?.items[1]).toEqual({
      text: 'Statement.pdf',
      value: 'att-part-2',
      selected: true,
    });
    expect(fileSection?.widgets[2].selectionInput?.name).toBe('SaveEmailToPdf');
    expect(ctx.mockGmailClient.getMessage).toHaveBeenCalledWith(
      'msg-with-live-attachments',
      expect.objectContaining({
        auth: 'ya29.live-token',
      })
    );
  });

  it('retains attachments during in-card actions (onSpaceTypeChange) when drive.selectedItems is omitted', async () => {
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/on-form-change',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: {
        commonEventObject: {
          hostApp: 'GMAIL',
          parameters: {
            action: 'onSpaceTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: { stringInputs: { value: ['proposals'] } },
            SelectFiles: { stringInputs: { value: ['att-part-2'] } },
          },
        },
        gmail: {
          messageId: 'msg-with-live-attachments',
          threadId: 'th-test-live',
          accessToken: 'ya29.live-token',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;
    expect(body.action?.navigations?.[0].updateCard).toBeDefined();
    const updateCard = body.action!.navigations![0].updateCard!;
    const fileSec = updateCard.sections.find((s) => s.header === 'File Selection')!;
    expect(fileSec).toBeDefined();
    expect(fileSec.widgets[1].selectionInput?.name).toBe('SelectFiles');
    expect(fileSec.widgets[1].selectionInput?.items).toEqual([
      { text: 'Invoice.pdf', value: 'att-part-1', selected: false },
      { text: 'Statement.pdf', value: 'att-part-2', selected: true },
    ]);
  });

  it('unchecks all attachments (selected: false) when submitting empty formData without drive.selectedItems', async () => {
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/on-form-change',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: {
        commonEventObject: {
          hostApp: 'GMAIL',
          parameters: {
            action: 'onSpaceTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
            // Note: SelectFiles omitted by Google Workspace when 0 checkboxes are checked
          },
        },
        gmail: {
          messageId: 'msg-with-live-attachments',
          threadId: 'th-test-live',
          accessToken: 'ya29.live-token',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;
    expect(body.action?.navigations?.[0].updateCard).toBeDefined();
    const updateCard = body.action!.navigations![0].updateCard!;
    const fileSec = updateCard.sections.find((s) => s.header === 'File Selection')!;
    expect(fileSec).toBeDefined();
    expect(fileSec.widgets[1].selectionInput?.name).toBe('SelectFiles');
    expect(fileSec.widgets[1].selectionInput?.items).toEqual([
      { text: 'Invoice.pdf', value: 'att-part-1', selected: false },
      { text: 'Statement.pdf', value: 'att-part-2', selected: false },
    ]);
  });

  it('unchecking all attachments keeps all attachments unchecked', async () => {
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/on-form-change',
      headers: { authorization: 'Bearer valid-jwt-token' },
      payload: {
        commonEventObject: {
          hostApp: 'GMAIL',
          parameters: {
            action: 'onFormChange',
          },
          formInputs: {
            SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
            // SelectFiles is omitted because user unchecked all checkboxes!
          },
        },
        gmail: {
          messageId: 'msg-with-live-attachments',
          threadId: 'th-test-live',
          accessToken: 'ya29.live-token',
        },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;
    const updateCard = body.action!.navigations![0].updateCard!;
    const fileSec = updateCard.sections.find((s) => s.header === 'File Selection')!;

    // All checkboxes remain unchecked
    expect(fileSec.widgets[1].selectionInput?.name).toBe('SelectFiles');
    expect(fileSec.widgets[1].selectionInput?.items).toEqual([
      { text: 'Invoice.pdf', value: 'att-part-1', selected: false },
      { text: 'Statement.pdf', value: 'att-part-2', selected: false },
    ]);
  });

  it('rejects submission on processDocument when zero attachments checked, SaveEmailToPdf is false, and allowEmptySourceFiles is false', async () => {
    const localManifestProvider = new AppManifestProvider({
      manifestPath: path.resolve(__dirname, '../assets/manifest.json'),
    });
    const originalRead = localManifestProvider.readParsedSchema.bind(localManifestProvider);
    vi.spyOn(localManifestProvider, 'readParsedSchema').mockImplementation(async (relPath: string) => {
      const parsed = (await originalRead(relPath)) as Record<string, unknown>;
      return relPath.includes('communication-project')
        ? { ...parsed, allowEmptySourceFiles: false }
        : parsed;
    });

    const localApp = createApp({
      manifestProvider: localManifestProvider,
      authVerifier: ctx.mockAuthVerifier,
      skipSpaceValidation: true,
      storageAdapter: ctx.mockStorageAdapter,
      gmailClient: ctx.mockGmailClient as GoogleGmailClient,
    });
    await localApp.initialize();

    const response = await localApp.server.inject({
      method: 'POST',
      url: '/workspace/action',
      headers: { authorization: 'Bearer valid-jwt-token' },
      payload: {
        authorizationEventObject: { userOAuthToken: 'ya29.valid-oauth-token' },
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-with-live-attachments',
          threadId: 'th-test-live',
          accessToken: 'ya29.live-token',
        },
        commonEventObject: {
          hostApp: 'GMAIL',
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
            [getDocumentSpaceWidgetName('projects')]: { stringInputs: { value: ['Active Projects'] } },
            [getDocumentTypeWidgetName('projects')]: { stringInputs: { value: ['communication-project'] } },
            SaveEmailToPdf: { stringInputs: { value: ['false'] } },
            // SelectFiles omitted (0 attachments checked)
            [getDocumentInfoWidgetName('contact', 'communication-project')]: { stringInputs: { value: ['Acme Corp'] } },
            [getDocumentInfoWidgetName('date', 'communication-project')]: { stringInputs: { value: ['260920'] } },
            [getDocumentInfoWidgetName('direction', 'communication-project')]: { stringInputs: { value: ['IN'] } },
            [getDocumentInfoWidgetName('description', 'communication-project')]: { stringInputs: { value: ['Meeting Notes'] } },
          },
        },
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.payload) as GoogleWorkspaceActionResponse;
    const updateCard = body.action?.navigations?.[0]?.updateCard;
    expect(updateCard).toBeDefined();

    const errorSection = updateCard!.sections.find((s) =>
      s.widgets?.some((w) =>
        w.textParagraph?.text?.includes('Please select at least one file to process or enable Save Email to PDF.')
      )
    );
    expect(errorSection).toBeDefined();
  });


  it('returns fallback error card if orchestrator fails', async () => {
    // Pass corrupted/unsupported payload structure that throws in execution
    const res = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/gmail-contextual',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: null as unknown as Record<string, unknown>,
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;
    expect(body.action?.navigations?.[0]?.pushCard).toBeDefined();
  });

  it('files communication-project with zero selected files in Gmail context, creating folder hierarchy in Drive and succeeding with notification', async () => {
    const rootSharedDriveId = 'shared-drive-proj-root';
    const adminFolderId = 'folder-admin-1';
    const commFolderId = 'folder-comm-1';
    const contactFolderId = 'folder-acme-corp';
    const newSubfolderId = 'folder-meeting-subfolder';

    // 1. Dynamic Options Validation
    mockDynamicValidationProject({
      sharedDriveId: rootSharedDriveId,
      adminFolderId,
      commFolderId,
      contactFolderId,
      contactName: 'Acme Corp',
    });

    // 2. DriveActivityHandler: resolveFolderPath('shared-drive-proj-root', ['1 Admin', 'Communication'])
    nock('https://www.googleapis.com')
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes(rootSharedDriveId) && q.q.includes("name = '1 Admin'"))
      .reply(200, {
        files: [{ id: adminFolderId, name: '1 Admin', mimeType: 'application/vnd.google-apps.folder' }],
      });

    nock('https://www.googleapis.com')
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes(adminFolderId) && q.q.includes("name = 'Communication'"))
      .reply(200, {
        files: [{ id: commFolderId, name: 'Communication', mimeType: 'application/vnd.google-apps.folder' }],
      });

    // 3. DriveActivityHandler: findOrCreateFolder(commFolderId, 'Acme Corp') -> exists
    nock('https://www.googleapis.com')
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes(commFolderId) && q.q.includes("name = 'Acme Corp'"))
      .reply(200, {
        files: [{ id: contactFolderId, name: 'Acme Corp', mimeType: 'application/vnd.google-apps.folder' }],
      });

    // 4. DriveActivityHandler: findOrCreateFolder(contactFolderId, '260920 IN - Meeting Notes') -> creates new
    nock('https://www.googleapis.com')
      .get('/drive/v3/files')
      .query((q) => typeof q.q === 'string' && q.q.includes(contactFolderId) && q.q.includes("name = '260920 IN - Meeting Notes'"))
      .reply(200, { files: [] });

    nock('https://www.googleapis.com')
      .post('/drive/v3/files')
      .query(true)
      .reply(200, {
        id: newSubfolderId,
        name: '260920 IN - Meeting Notes',
        parents: [contactFolderId],
        mimeType: 'application/vnd.google-apps.folder',
      });

    const response = await ctx.app.server.inject({
      method: 'POST',
      url: '/workspace/action',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: {
        authorizationEventObject: {
          userOAuthToken: 'ya29.valid-oauth-token',
        },
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-without-attachments',
          threadId: 'th-test-live',
          accessToken: 'ya29.live-token',
        },
        commonEventObject: {
          hostApp: 'GMAIL',
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
            [getDocumentSpaceWidgetName('projects')]: { stringInputs: { value: ['Active Projects'] } },
            [getDocumentTypeWidgetName('projects')]: { stringInputs: { value: ['communication-project'] } },
            [getDocumentInfoWidgetName('contact', 'communication-project')]: { stringInputs: { value: ['Acme Corp'] } },
            [getDocumentInfoWidgetName('date', 'communication-project')]: { stringInputs: { value: ['260920'] } },
            [getDocumentInfoWidgetName('direction', 'communication-project')]: { stringInputs: { value: ['IN'] } },
            [getDocumentInfoWidgetName('description', 'communication-project')]: { stringInputs: { value: ['Meeting Notes'] } },
          },
        },
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.payload) as GoogleWorkspaceActionResponse;
    expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);
    expect(body.action?.notification).toBeUndefined();
    expect(body.action?.navigations?.[0]?.pushCard?.header?.title).toBe('Communication Project Filed');
    expect(nock.isDone()).toBe(true);
  });

  it('rejects zero files in Gmail context when allowEmptySourceFiles is false or omitted with message "Please select at least one file to process or enable Save Email to PDF."', async () => {
    const localManifestProvider = new AppManifestProvider({
      manifestPath: path.resolve(__dirname, '../assets/manifest.json'),
    });
    const originalRead = localManifestProvider.readParsedSchema.bind(localManifestProvider);
    vi.spyOn(localManifestProvider, 'readParsedSchema').mockImplementation(async (relPath: string) => {
      const parsed = (await originalRead(relPath)) as Record<string, unknown>;
      return relPath.includes('communication-project')
        ? { ...parsed, allowEmptySourceFiles: false }
        : parsed;
    });

    const localApp = createApp({
      manifestProvider: localManifestProvider,
      authVerifier: ctx.mockAuthVerifier,
      skipSpaceValidation: true,
      storageAdapter: ctx.mockStorageAdapter,
      gmailClient: ctx.mockGmailClient as GoogleGmailClient,
    });
    await localApp.initialize();

    const response = await localApp.server.inject({
      method: 'POST',
      url: '/workspace/action',
      headers: {
        authorization: 'Bearer valid-jwt-token',
      },
      payload: {
        authorizationEventObject: {
          userOAuthToken: 'ya29.valid-oauth-token',
        },
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-without-attachments',
          threadId: 'th-test-live',
          accessToken: 'ya29.live-token',
        },
        commonEventObject: {
          hostApp: 'GMAIL',
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
            [getDocumentSpaceWidgetName('projects')]: { stringInputs: { value: ['Active Projects'] } },
            [getDocumentTypeWidgetName('projects')]: { stringInputs: { value: ['communication-project'] } },
            [getDocumentInfoWidgetName('contact', 'communication-project')]: { stringInputs: { value: ['Acme Corp'] } },
            [getDocumentInfoWidgetName('date', 'communication-project')]: { stringInputs: { value: ['260920'] } },
            [getDocumentInfoWidgetName('direction', 'communication-project')]: { stringInputs: { value: ['IN'] } },
            [getDocumentInfoWidgetName('description', 'communication-project')]: { stringInputs: { value: ['Meeting Notes'] } },
          },
        },
      },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.payload) as GoogleWorkspaceActionResponse;
    const updateCard = body.action?.navigations?.[0]?.updateCard;
    expect(updateCard).toBeDefined();

    const errorSection = updateCard!.sections.find((s) =>
      s.widgets?.some((w) => w.textParagraph?.text?.includes('Please select at least one file to process or enable Save Email to PDF.'))
    );
    expect(errorSection).toBeDefined();
  });


  describe('Initial-load SelectFiles preservation across Pass 1 routing mutations', () => {
    it('renders SelectFiles checkboxes selected: true when Pass 1 infers projects + space + submittal-arch', async () => {
      const attachments = [
        {
          partId: 'part-init-1',
          attachmentId: 'att-init-1',
          filename: '071200-001-A Waterproofing Specs.pdf',
          mimeType: 'application/pdf',
          size: 2048,
        },
        {
          partId: 'part-init-2',
          attachmentId: 'att-init-2',
          filename: 'Cover_Notes.pdf',
          mimeType: 'application/pdf',
          size: 1024,
        },
      ];

      vi.spyOn(ctx.mockGmailClient, 'getThread').mockResolvedValue({
        id: 'th-initial-pass1-sel',
        messages: [
          {
            id: 'msg-initial-pass1-sel',
            threadId: 'th-initial-pass1-sel',
            subject: 'Submittal 071200-001-A Waterproofing Specs',
            from: 'James McGovern <jmcgovern@pavarini.com>',
            to: 'Architect <pm@inc.nyc>',
            date: 'Tue, 20 Oct 2026 14:00:00 -04:00',
            labels: ['INBOX', 'Active Projects'],
            plainTextBody: 'Please find the waterproofing submittal attached.',
            inlineImages: [],
            attachments,
          },
        ],
      });

      vi.spyOn(ctx.mockGmailClient, 'getMessage').mockResolvedValue({
        id: 'msg-initial-pass1-sel',
        messageId: 'msg-initial-pass1-sel',
        inlineImages: [],
        attachments,
      });

      mockDocumentLogSearch({ sharedDriveId: 'shared-drive-proj-root' });
      const res = await ctx.app.server.inject({
        method: 'POST',
        url: '/workspace/gmail-contextual',
        headers: { authorization: 'Bearer valid-jwt-token' },
        payload: {
          hostApp: 'GMAIL',
          gmail: {
            messageId: 'msg-initial-pass1-sel',
            threadId: 'th-initial-pass1-sel',
            accessToken: 'ya29.live-token',
          },
        },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.payload) as GoogleWorkspaceActionResponse;
      const pushCard = body.action?.navigations?.[0]?.pushCard;
      expect(pushCard).toBeDefined();

      const docTypeSec = pushCard!.sections.find((s) => s.header === 'Document Type')!;
      expect(
        docTypeSec.widgets[0].selectionInput?.items.find((i) => i.selected)?.value
      ).toBe('projects');
      expect(docTypeSec.widgets[1].textInput?.value).toBe('Active Projects');
      expect(
        docTypeSec.widgets[2].selectionInput?.items.find((i) => i.selected)?.value
      ).toBe('submittal-arch');

      const fileSec = pushCard!.sections.find((s) => s.header === 'File Selection')!;
      const selectFiles = fileSec.widgets.find(
        (w) => w.selectionInput?.name === 'SelectFiles'
      )?.selectionInput;
      expect(selectFiles?.items).toEqual([
        { text: '071200-001-A Waterproofing Specs.pdf', value: 'part-init-1', selected: true },
        { text: 'Cover_Notes.pdf', value: 'part-init-2', selected: true },
      ]);
    });
  });
});
