import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance, type Mock } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { OAuth2Client } from 'google-auth-library';
import { createApp, type AppInstance } from '../../src/app/server';
import {
  injectWorkspaceRequest,
  DEFAULT_WORKSPACE_BASE_URL,
} from './utils/workspace-request';
import { mockAllowedDocumentTypes } from '../utils/manifest-test-helper';
import { AppManifestProvider } from '../../src/infrastructure/manifest/app-manifest-provider';
import { GoogleDriveClient } from '../../src/infrastructure/drive/drive-client';
import { GoogleSheetsClient, type GoogleSheetsClientOptions } from '../../src/infrastructure/sheets';
import { CompiledSchemaRegistry } from '../../src/features/document/adapters/compiled-schema-registry';
import { HandlebarsAdapter } from '../../src/infrastructure/template-engine/handlebars-adapter';
import * as jsonLogicGraph from '../../src/infrastructure/validation/json-logic-graph';
import type { WorkspaceAuthVerifierPort } from '../../src/infrastructure/workspace-addon/api';
import type { DocumentSpaceStoragePort } from '../../src/features/document-space/ports';
import type { DriveServicePort, DocumentServicePort } from '../../src/features/document/ports';
import {
  GoogleWorkspaceActionResponseSchema,
  GoogleWorkspaceCardSchema,
  GoogleWorkspaceHeaderSchema,
  GoogleWorkspaceSectionSchema,
} from '../../src/infrastructure/workspace-addon/ui-blocks';
import {
  getDocumentTypeWidgetName,
  getDocumentSpaceWidgetName,
} from '../../src/features/schema-driven-ui/blocks/document-type-selection';
import { getDocumentInfoWidgetName } from '../../src/features/schema-driven-ui/blocks/document-info';

interface WidgetStub {
  textParagraph?: { text?: string };
  textInput?: { name: string; value?: string; initialSuggestions?: { items: { text: string }[] } };
  selectionInput?: { name: string; type?: string; items: { text?: string; value: string; selected?: boolean }[] };
  buttonList?: { buttons: Array<{ text: string; onClick?: { action?: { function?: string; parameters?: Array<{ key: string; value: string }> } } }> };
}

interface SectionStub {
  header?: string;
  collapsible?: boolean;
  widgets: WidgetStub[];
}

function findSection(sections: SectionStub[], header: string): SectionStub | undefined {
  return sections.find((s) => s.header === header);
}

function findWidget(section: SectionStub | undefined, name: string): WidgetStub | undefined {
  return section?.widgets.find(
    (w) => w.textInput?.name === name || w.selectionInput?.name === name
  );
}

describe('Workspace Addon UI E2E Test Suite', () => {
  let app: AppInstance;
  let mockAuthVerifier: WorkspaceAuthVerifierPort;
  let mockStorageAdapter: DocumentSpaceStoragePort;
  let mockDriveService: DriveServicePort;
  let mockDocumentService: DocumentServicePort & {
    initialize: ReturnType<typeof vi.fn>;
    processDocument: Mock<DocumentServicePort['processDocument']>;
  };
  let manifestProvider: AppManifestProvider;

  let driveNetworkSpy: MockInstance;
  let oauthNetworkSpy: MockInstance;
  let fetchSpy: MockInstance;

  beforeEach(async () => {
    // 1. Guard against any real network calls from Google SDKs or global fetch
    driveNetworkSpy = vi
      .spyOn(
        GoogleDriveClient.prototype as unknown as { executeWithRetry: () => unknown },
        'executeWithRetry'
      )
      .mockImplementation(() => {
        throw new Error('Unexpected network call via GoogleDriveClient.executeWithRetry');
      });
    vi.spyOn(GoogleDriveClient.prototype, 'listFolders').mockResolvedValue({ folders: [] });
    oauthNetworkSpy = vi
      .spyOn(OAuth2Client.prototype, 'verifyIdToken')
      .mockImplementation(async () => {
        throw new Error('Unexpected network call via OAuth2Client.verifyIdToken');
      });
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('Unexpected network call via globalThis.fetch');
    });

    // 2. Configure mocks injected at the application edge
    mockAuthVerifier = {
      verifyToken: vi.fn().mockImplementation(async (header?: string) => {
        if (header && header.startsWith('Bearer valid-')) {
          return {
            isValid: true,
            payload: { email: 'e2e-tester@example.com', sub: 'user-e2e-123' },
          };
        }
        return {
          isValid: false,
          error: 'Unauthorized ID token',
        };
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
        data: {
          type: 'communication-project',
          data: {
            contact: 'Acme Corp',
            date: '260921',
            direction: 'IN',
            description: 'E2E Test Execution',
          },
        },
        activities: [],
        outputs: [],
      }),
    };

    // 3. Load the real manifest configuration from disk
    const manifestPath = path.resolve(__dirname, '../../assets/manifest.json');
    manifestProvider = new AppManifestProvider({ manifestPath });

    // 4. Initialize application with edge-injected mocks
    app = createApp({
      manifestProvider,
      authVerifier: mockAuthVerifier,
      storageAdapter: mockStorageAdapter,
      driveService: mockDriveService,
      driveContextClient: {
        getFile: (fileId: string) => mockDriveService.getFile(fileId),
        listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
      },
      documentService: mockDocumentService,
    });

    await app.initialize();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Skeleton initialization & dependency injection', () => {
    it('initializes app with real assets/manifest.json and edge-injected mock documentService', () => {
      expect(app.server).toBeDefined();
      expect(app.documentService).toBe(mockDocumentService);
      expect(mockDocumentService.initialize).toHaveBeenCalled();
    });

    it('proves no real network calls are made during initialization', () => {
      expect(driveNetworkSpy).not.toHaveBeenCalled();
      expect(oauthNetworkSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('Base server.inject execution against mock and manifest', () => {
    it('executes POST /workspace/drive-items-selected with server.inject using real manifest and mocks', async () => {
      const triggerPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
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

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: triggerPayload,
      });

      // 1. Assert status code
      expect(response.statusCode).toBe(200);

      const body = JSON.parse(response.payload);

      // 2. Validate Google Workspace Action Response contract
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);
      expect(body.action?.navigations).toBeDefined();

      const pushCard = body.action!.navigations![0].pushCard;
      expect(pushCard).toBeDefined();
      expect(pushCard.header.title).toBe('INC-IO Engine');
      expect(pushCard.header.subtitle).toBe('Process Document');

      // 3. Verify sections loaded from real manifest.json
      const sections = pushCard.sections;

      // Section 1: Document Type selection block
      const docTypeSection = findSection(sections, 'Document Type');
      expect(docTypeSection).toBeDefined();
      expect(docTypeSection?.widgets).toHaveLength(3);

      const spaceTypeWidget = findWidget(docTypeSection, 'SelectDocumentSpaceType');
      expect(spaceTypeWidget?.selectionInput?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: 'Projects', value: 'projects' }),
          expect.objectContaining({ text: 'Proposals', value: 'proposals' }),
        ])
      );

      // Verify Document Space text input has suggestions populated from mockStorageAdapter
      const spaceWidget = findWidget(docTypeSection, getDocumentSpaceWidgetName('projects'));
      expect(spaceWidget?.textInput?.initialSuggestions?.items).toEqual([
        { text: 'Active Projects' },
      ]);

      // Verify Document Type dropdown contains allowed document types for 'projects' from manifest
      const docTypeWidget = findWidget(docTypeSection, getDocumentTypeWidgetName('projects'));
      expect(docTypeWidget?.selectionInput?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: 'communication-project' }),
        ])
      );

      // Section 2: Document Data section from communication-project.json
      const docDataSection = findSection(sections, 'Document Data');
      expect(docDataSection).toBeDefined();

      const fieldNames = (docDataSection?.widgets ?? []).map(
        (w) => w.textInput?.name ?? w.selectionInput?.name
      );
      expect(fieldNames).toContain(getDocumentInfoWidgetName('contact', 'communication-project'));
      expect(fieldNames).toContain(getDocumentInfoWidgetName('date', 'communication-project'));
      expect(fieldNames).toContain(getDocumentInfoWidgetName('direction', 'communication-project'));
      expect(fieldNames).toContain(getDocumentInfoWidgetName('description', 'communication-project'));

      // Section 3: Admin collapsible section
      const adminSection = findSection(sections, 'Admin');
      expect(adminSection).toBeDefined();
      expect(adminSection?.collapsible).toBe(true);

      // 4. Assert mocks were invoked
      expect(mockAuthVerifier.verifyToken).toHaveBeenCalledWith('Bearer valid-e2e-token');
      expect(mockStorageAdapter.fetchSpaces).toHaveBeenCalledWith(
        expect.objectContaining({ fetchMethod: 'shared_drives' }),
        'projects'
      );

      // 5. Explicitly prove NO real network calls occurred
      expect(driveNetworkSpy).not.toHaveBeenCalled();
      expect(oauthNetworkSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('executes POST /workspace/homepage with server.inject and proves zero network calls', async () => {
      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/homepage',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);
      expect(body.action?.navigations?.[0]?.pushCard?.header?.title).toBe('INC-IO Engine');

      // Verify zero network calls
      expect(driveNetworkSpy).not.toHaveBeenCalled();
      expect(oauthNetworkSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('rejects unauthorized requests with 401 without making external network calls', async () => {
      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer invalid-token',
        },
        payload: {},
      });

      expect(response.statusCode).toBe(401);
      expect(mockAuthVerifier.verifyToken).toHaveBeenCalledWith('Bearer invalid-token');

      // Verify zero network calls
      expect(driveNetworkSpy).not.toHaveBeenCalled();
      expect(oauthNetworkSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('Form Change Behaviors (onSpaceTypeChange & onDocumentTypeChange)', () => {
    const createCommunicationProjectInputs = () => ({
      [getDocumentInfoWidgetName('contact', 'communication-project')]: {
        stringInputs: { value: ['Acme Corp'] },
      },
      [getDocumentInfoWidgetName('date', 'communication-project')]: {
        stringInputs: { value: ['260921'] },
      },
      [getDocumentInfoWidgetName('direction', 'communication-project')]: {
        stringInputs: { value: ['OT'] },
      },
      [getDocumentInfoWidgetName('description', 'communication-project')]: {
        stringInputs: { value: ['Initial Discussion'] },
      },
    });

    it('executes onSpaceTypeChange, ensures no field input collisions on new document type via dynamic suffixes, and retains all previous data when toggling back', async () => {
      const spaceChangeToProposalsPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        commonEventObject: {
          parameters: {
            action: 'onSpaceTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['proposals'] },
            },
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
            [getDocumentSpaceWidgetName('projects')]: {
              stringInputs: { value: ['Active Projects'] },
            },
            ...createCommunicationProjectInputs(),
          },
        },
      };

      const response1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: spaceChangeToProposalsPayload,
      });

      // 1. Assert status code and schema
      expect(response1.statusCode).toBe(200);
      const body1 = JSON.parse(response1.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body1)).toBe(true);

      // 2. Assert updateCard UI reload
      const updateCard1 = body1.action?.navigations?.[0]?.updateCard;
      expect(updateCard1).toBeDefined();

      const sections1 = updateCard1.sections;

      // 3. Assert Document Type Selection Section
      const docTypeSection1 = sections1.find(
        (s: { header?: string }) => s.header === 'Document Type'
      );
      expect(docTypeSection1).toBeDefined();

      const spaceTypeWidget1 = docTypeSection1.widgets.find(
        (w: { selectionInput?: { name: string } }) => w.selectionInput?.name === 'SelectDocumentSpaceType'
      );
      const selectedSpaceItem1 = spaceTypeWidget1?.selectionInput?.items.find(
        (item: { value: string; selected?: boolean }) => item.value === 'proposals'
      );
      expect(selectedSpaceItem1?.selected).toBe(true);

      // Assert Document Space widget updated for proposals
      const spaceWidget1 = docTypeSection1.widgets.find(
        (w: { textInput?: { name: string } }) => w.textInput?.name === getDocumentSpaceWidgetName('proposals')
      );
      expect(spaceWidget1).toBeDefined();

      // Assert Document Type defaults to first allowed type for proposals (communication-proposal)
      const docTypeWidget1 = docTypeSection1.widgets.find(
        (w: { selectionInput?: { name: string } }) => w.selectionInput?.name === getDocumentTypeWidgetName('proposals')
      );
      expect(docTypeWidget1).toBeDefined();
      expect(docTypeWidget1?.selectionInput?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: 'communication-proposal', selected: true }),
        ])
      );

      // 4. Assert Document Data Section: dynamic suffixes ensure no collisions for communication-proposal
      const docDataSection1 = sections1.find(
        (s: { header?: string }) => s.header === 'Document Data'
      );
      expect(docDataSection1).toBeDefined();

      // Check fields for the newly active document type (communication-proposal) are clean (no collision from communication-project)
      const contactWidget1 = docDataSection1.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-proposal')
      );
      expect(contactWidget1).toBeDefined();
      expect(contactWidget1?.textInput?.value).toBeUndefined();

      const dateWidget1 = docDataSection1.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('date', 'communication-proposal')
      );
      expect(dateWidget1).toBeDefined();
      expect(dateWidget1?.textInput?.value).toBeUndefined();

      const descriptionWidget1 = docDataSection1.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('description', 'communication-proposal')
      );
      expect(descriptionWidget1).toBeDefined();
      expect(descriptionWidget1?.textInput?.value).toBeUndefined();

      // Direction should default to schema defaultValue ('IN') rather than previous entered value ('OT')
      const directionWidget1 = docDataSection1.widgets.find(
        (w: { selectionInput?: { name: string } }) =>
          w.selectionInput?.name === getDocumentInfoWidgetName('direction', 'communication-proposal')
      );
      expect(directionWidget1).toBeDefined();
      const selectedDirectionItem1 = directionWidget1?.selectionInput?.items.find(
        (item: { value: string; selected?: boolean }) => item.value === 'IN'
      );
      expect(selectedDirectionItem1?.selected).toBe(true);

      // Verify old document type widgets are not rendered in proposal view
      const oldFields1 = docDataSection1.widgets.filter(
        (w: { textInput?: { name: string }; selectionInput?: { name: string } }) => {
          const name = w.textInput?.name ?? w.selectionInput?.name ?? '';
          return name.endsWith('_communication-project');
        }
      );
      expect(oldFields1).toHaveLength(0);

      // 5. Toggle back to 'projects': all previous form data must be fully retained and restored
      const spaceChangeBackToProjectsPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        commonEventObject: {
          parameters: {
            action: 'onSpaceTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['projects'] },
            },
            [getDocumentTypeWidgetName('proposals')]: {
              stringInputs: { value: ['communication-proposal'] },
            },
            [getDocumentSpaceWidgetName('proposals')]: {
              stringInputs: { value: ['Client Proposals'] },
            },
            ...createCommunicationProjectInputs(),
          },
        },
      };

      const response2 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: spaceChangeBackToProjectsPayload,
      });

      expect(response2.statusCode).toBe(200);
      const body2 = JSON.parse(response2.payload);
      const updateCard2 = body2.action?.navigations?.[0]?.updateCard;
      expect(updateCard2).toBeDefined();

      const docDataSection2 = updateCard2.sections.find(
        (s: { header?: string }) => s.header === 'Document Data'
      );
      expect(docDataSection2).toBeDefined();

      // Verify all retained communication-project fields are faithfully restored
      const contactWidget2 = docDataSection2.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-project')
      );
      expect(contactWidget2?.textInput?.value).toBe('Acme Corp');

      const dateWidget2 = docDataSection2.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('date', 'communication-project')
      );
      expect(dateWidget2?.textInput?.value).toBe('260921');

      const directionWidget2 = docDataSection2.widgets.find(
        (w: { selectionInput?: { name: string } }) =>
          w.selectionInput?.name === getDocumentInfoWidgetName('direction', 'communication-project')
      );
      const selectedDirectionItem2 = directionWidget2?.selectionInput?.items.find(
        (item: { value: string; selected?: boolean }) => item.value === 'OT'
      );
      expect(selectedDirectionItem2?.selected).toBe(true);

      const descriptionWidget2 = docDataSection2.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('description', 'communication-project')
      );
      expect(descriptionWidget2?.textInput?.value).toBe('Initial Discussion');

      // 6. Explicitly prove NO real network calls occurred throughout
      expect(driveNetworkSpy).not.toHaveBeenCalled();
      expect(oauthNetworkSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('executes onDocumentTypeChange, avoids field collisions on switching document type, and retains data when switching back', async () => {
      // Inject test-scoped Manifest override at AppManifestProvider seam before startup hydration
      mockAllowedDocumentTypes(manifestProvider, 'projects', ['communication-project', 'communication-proposal']);
      app = createApp({
        manifestProvider,
        authVerifier: mockAuthVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: {
          getFile: (fileId: string) => mockDriveService.getFile(fileId),
          listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
        },
        documentService: mockDocumentService,
      });
      await app.initialize();

      // Step 1: Switch document type from 'communication-project' to 'communication-proposal' within 'projects' space
      const docTypeChangeToProposalPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        commonEventObject: {
          parameters: {
            action: 'onDocumentTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['projects'] },
            },
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-proposal'] },
            },
            [getDocumentSpaceWidgetName('projects')]: {
              stringInputs: { value: ['Active Projects'] },
            },
            ...createCommunicationProjectInputs(),
          },
        },
      };

      const response1 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: docTypeChangeToProposalPayload,
      });

      // 1. Assert status code and schema
      expect(response1.statusCode).toBe(200);
      const body1 = JSON.parse(response1.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body1)).toBe(true);

      // 2. Assert updateCard UI reload
      const updateCard1 = body1.action?.navigations?.[0]?.updateCard;
      expect(updateCard1).toBeDefined();

      const sections1 = updateCard1.sections;

      // 3. Assert Document Type Selection Section shows communication-proposal selected
      const docTypeSection1 = sections1.find(
        (s: { header?: string }) => s.header === 'Document Type'
      );
      expect(docTypeSection1).toBeDefined();

      const docTypeWidget1 = docTypeSection1.widgets.find(
        (w: { selectionInput?: { name: string } }) => w.selectionInput?.name === getDocumentTypeWidgetName('projects')
      );
      expect(docTypeWidget1).toBeDefined();
      const selectedDocTypeItem1 = docTypeWidget1?.selectionInput?.items.find(
        (item: { value: string; selected?: boolean }) => item.value === 'communication-proposal'
      );
      expect(selectedDocTypeItem1?.selected).toBe(true);

      // 4. Assert Document Data Section renders clean communication-proposal fields (no collision with communication-project)
      const docDataSection1 = sections1.find(
        (s: { header?: string }) => s.header === 'Document Data'
      );
      expect(docDataSection1).toBeDefined();

      const contactWidget1 = docDataSection1.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-proposal')
      );
      expect(contactWidget1).toBeDefined();
      expect(contactWidget1?.textInput?.value).toBeUndefined();

      const directionWidget1 = docDataSection1.widgets.find(
        (w: { selectionInput?: { name: string } }) =>
          w.selectionInput?.name === getDocumentInfoWidgetName('direction', 'communication-proposal')
      );
      expect(directionWidget1).toBeDefined();
      const selectedDirectionItem1 = directionWidget1?.selectionInput?.items.find(
        (item: { value: string; selected?: boolean }) => item.value === 'IN'
      );
      expect(selectedDirectionItem1?.selected).toBe(true);

      // Verify inactive communication-project widgets are not rendered
      const oldFields = docDataSection1.widgets.filter(
        (w: { textInput?: { name: string }; selectionInput?: { name: string } }) => {
          const name = w.textInput?.name ?? w.selectionInput?.name ?? '';
          return name.endsWith('_communication-project');
        }
      );
      expect(oldFields).toHaveLength(0);

      // Step 2: Switch document type back to 'communication-project' within 'projects' space
      const docTypeChangeBackToProjectPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        commonEventObject: {
          parameters: {
            action: 'onDocumentTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['projects'] },
            },
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
            [getDocumentSpaceWidgetName('projects')]: {
              stringInputs: { value: ['Active Projects'] },
            },
            // Previous communication-project values retained in the client form data
            ...createCommunicationProjectInputs(),
            // Along with newly entered proposal values
            [getDocumentInfoWidgetName('contact', 'communication-proposal')]: {
              stringInputs: { value: ['Proposal Client Corp'] },
            },
          },
        },
      };

      const response2 = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: docTypeChangeBackToProjectPayload,
      });

      expect(response2.statusCode).toBe(200);
      const body2 = JSON.parse(response2.payload);
      const updateCard2 = body2.action?.navigations?.[0]?.updateCard;
      expect(updateCard2).toBeDefined();

      const docDataSection2 = updateCard2.sections.find(
        (s: { header?: string }) => s.header === 'Document Data'
      );
      expect(docDataSection2).toBeDefined();

      // Verify all retained communication-project fields are restored
      const contactWidget2 = docDataSection2.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-project')
      );
      expect(contactWidget2?.textInput?.value).toBe('Acme Corp');

      const dateWidget2 = docDataSection2.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('date', 'communication-project')
      );
      expect(dateWidget2?.textInput?.value).toBe('260921');

      const directionWidget2 = docDataSection2.widgets.find(
        (w: { selectionInput?: { name: string } }) =>
          w.selectionInput?.name === getDocumentInfoWidgetName('direction', 'communication-project')
      );
      const selectedDirectionItem2 = directionWidget2?.selectionInput?.items.find(
        (item: { value: string; selected?: boolean }) => item.value === 'OT'
      );
      expect(selectedDirectionItem2?.selected).toBe(true);

      const descriptionWidget2 = docDataSection2.widgets.find(
        (w: { textInput?: { name: string } }) =>
          w.textInput?.name === getDocumentInfoWidgetName('description', 'communication-project')
      );
      expect(descriptionWidget2?.textInput?.value).toBe('Initial Discussion');

      // 5. Explicitly prove NO real network calls occurred
      expect(driveNetworkSpy).not.toHaveBeenCalled();
      expect(oauthNetworkSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('File Selection Persistence & Reset across In-Card Cascading Updates (Ticket #176)', () => {
    const multiFileDriveItems = [
      { id: 'drive-file-001', title: 'Invoice_Alpha.pdf', mimeType: 'application/pdf' },
      { id: 'drive-file-002', title: 'Invoice_Beta.pdf', mimeType: 'application/pdf' },
    ];

    it('preserves multi-file partial selection across cascading in-card onFormChange update', async () => {
      const formChangePayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: multiFileDriveItems,
        },
        commonEventObject: {
          parameters: {
            action: 'onFormChange',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['projects'] },
            },
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
            SelectFiles: {
              stringInputs: { value: ['drive-file-002'] },
            },
            [getDocumentInfoWidgetName('contact', 'communication-project')]: {
              stringInputs: { value: ['Acme Corp'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: formChangePayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const updateCard = body.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();

      const fileSelectionSection = findSection(updateCard.sections, 'File Selection');
      expect(fileSelectionSection).toBeDefined();

      const selectFilesWidget = findWidget(fileSelectionSection, 'SelectFiles');
      expect(selectFilesWidget?.selectionInput?.type).toBe('CHECK_BOX');
      expect(selectFilesWidget?.selectionInput?.items).toEqual([
        { text: 'Invoice_Alpha.pdf', value: 'drive-file-001', selected: false },
        { text: 'Invoice_Beta.pdf', value: 'drive-file-002', selected: true },
      ]);
    });

    it('retains all-unchecked file state across cascading in-card onSpaceTypeChange update', async () => {
      const spaceChangePayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: multiFileDriveItems,
        },
        commonEventObject: {
          parameters: {
            action: 'onSpaceTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['proposals'] },
            },
            // SelectFiles is omitted or empty when all checkboxes are unchecked in Google Workspace
            [getDocumentInfoWidgetName('contact', 'communication-project')]: {
              stringInputs: { value: ['Acme Corp'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: spaceChangePayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const updateCard = body.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();

      const fileSelectionSection = findSection(updateCard.sections, 'File Selection');
      expect(fileSelectionSection).toBeDefined();

      const selectFilesWidget = findWidget(fileSelectionSection, 'SelectFiles');
      expect(selectFilesWidget?.selectionInput?.items).toEqual([
        { text: 'Invoice_Alpha.pdf', value: 'drive-file-001', selected: false },
        { text: 'Invoice_Beta.pdf', value: 'drive-file-002', selected: false },
      ]);
    });

    it('resets all files to selected: true and renders pushCard on refresh action', async () => {
      const refreshPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: multiFileDriveItems,
        },
        commonEventObject: {
          parameters: {
            action: 'refresh',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['projects'] },
            },
            SelectFiles: {
              stringInputs: { value: ['drive-file-002'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: refreshPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      // On refresh, isUpdateCard remains false, returning pushCard
      const pushCard = body.action?.navigations?.[0]?.pushCard;
      expect(pushCard).toBeDefined();

      const fileSelectionSection = findSection(pushCard.sections, 'File Selection');
      expect(fileSelectionSection).toBeDefined();

      const selectFilesWidget = findWidget(fileSelectionSection, 'SelectFiles');
      expect(selectFilesWidget?.selectionInput?.items).toEqual([
        { text: 'Invoice_Alpha.pdf', value: 'drive-file-001', selected: true },
        { text: 'Invoice_Beta.pdf', value: 'drive-file-002', selected: true },
      ]);
    });
  });

  describe('Document Processing & Action Schema Conformance (processDocument)', () => {
    const baseProcessInputs = () => ({
      SelectDocumentSpaceType: {
        stringInputs: { value: ['projects'] },
      },
      SelectFiles: {
        stringInputs: { value: ['drive-file-001'] },
      },
      [getDocumentSpaceWidgetName('projects')]: {
        stringInputs: { value: ['Active Projects'] },
      },
      [getDocumentInfoWidgetName('contact', 'communication-project')]: {
        stringInputs: { value: ['Acme Corp'] },
      },
      [getDocumentInfoWidgetName('date', 'communication-project')]: {
        stringInputs: { value: ['260921'] },
      },
      [getDocumentInfoWidgetName('direction', 'communication-project')]: {
        stringInputs: { value: ['IN'] },
      },
      [getDocumentInfoWidgetName('description', 'communication-project')]: {
        stringInputs: { value: ['E2E Test Execution'] },
      },
    });

    it('executes processDocument action successfully, maps human-readable document type to canonical backend key, asserts mocked service call, and returns schema-compliant success notification', async () => {
      const processPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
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
            ...baseProcessInputs(),
            // Human-readable document type display name from manifest
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['Communication Project'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: processPayload,
      });

      // 1. Assert status code
      expect(response.statusCode).toBe(200);

      const body = JSON.parse(response.payload);

      // 2. Structurally validate against GoogleWorkspaceActionResponse JSON schema
      expect([...Value.Errors(GoogleWorkspaceActionResponseSchema, body)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      // 3. Verify response pushes document-success-card with no notification toast
      expect(body.action?.notification).toBeUndefined();
      expect(body.action?.navigations?.[0]?.pushCard?.header?.title).toBe(
        'Communication Project Filed'
      );
      expect(body.action?.navigations?.[0]?.pushCard?.header?.subtitle).toBe('Active Projects');

      // 4. Assert that the documentService mock is called with the correct backend key mapped from the UI payload
      expect(mockDocumentService.processDocument).toHaveBeenCalledWith(
        {
          type: 'communication-project', // Canonical backend key strictly mapped from 'Communication Project'
          space: {
            id: 'space-projects-1',
            typeId: 'projects',
            name: 'Active Projects',
            abstractStorageId: 'folder-projects-1',
          },
          data: {
            contact: 'Acme Corp',
            date: '260921',
            direction: 'IN',
            description: 'E2E Test Execution',
          },
          sourceFiles: [
            {
              id: 'drive-file-001',
              name: 'Q4_Strategy_Plan.pdf',
              mimeType: 'application/pdf',
              origin: 'drive',
            },
          ],
        },
        'onSubmit'
      );

      // 5. Explicitly prove NO real network calls occurred
      expect(driveNetworkSpy).not.toHaveBeenCalled();
      expect(oauthNetworkSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('returns error update card with status message when all items in SelectFiles are unchecked on processDocument and allowEmptySourceFiles is false', async () => {
      const localManifestProvider = new AppManifestProvider({
        manifestPath: path.resolve(__dirname, '../../assets/manifest.json'),
      });
      const originalRead = localManifestProvider.readParsedSchema.bind(localManifestProvider);
      vi.spyOn(localManifestProvider, 'readParsedSchema').mockImplementation(
        async (relPath: string) => {
          const parsed = (await originalRead(relPath)) as Record<string, unknown>;
          return relPath.includes('communication-project')
            ? { ...parsed, allowEmptySourceFiles: false }
            : parsed;
        }
      );

      const localApp = createApp({
        manifestProvider: localManifestProvider,
        authVerifier: mockAuthVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: {
          getFile: (fileId: string) => mockDriveService.getFile(fileId),
          listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
        },
        documentService: mockDocumentService,
      });
      await localApp.initialize();

      const inputs = baseProcessInputs();
      delete (inputs as Record<string, unknown>).SelectFiles;

      const processPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: [
            { id: 'drive-file-001', title: 'File1.pdf', mimeType: 'application/pdf' },
            { id: 'drive-file-002', title: 'File2.pdf', mimeType: 'application/pdf' },
          ],
        },
        commonEventObject: {
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            ...inputs,
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(localApp.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: processPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const updateCard = body.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();

      const errorSection = updateCard.sections.find((s: SectionStub) =>
        s.widgets.some((w) => w.textParagraph?.text?.includes('Validation Errors:'))
      );
      expect(errorSection).toBeDefined();
      const errorWidget = errorSection?.widgets.find((w: WidgetStub) =>
        w.textParagraph?.text?.includes('Validation Errors:')
      );
      expect(errorWidget?.textParagraph?.text).toContain('Please select at least one file in Google Drive to process.');
      expect(mockDocumentService.processDocument).not.toHaveBeenCalled();


      const fileSelectionSection = findSection(updateCard.sections, 'File Selection');
      const selectFilesWidget = findWidget(fileSelectionSection, 'SelectFiles');
      expect(selectFilesWidget?.selectionInput?.items).toEqual([
        { text: 'File1.pdf', value: 'drive-file-001', selected: false },
        { text: 'File2.pdf', value: 'drive-file-002', selected: false },
      ]);
    });

    it('processes only checked file when multiple files are selected in Drive and only a subset is checked', async () => {
      const processPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: [
            { id: 'drive-file-001', title: 'First.pdf', mimeType: 'application/pdf' },
            { id: 'drive-file-002', title: 'Second.pdf', mimeType: 'application/pdf' },
          ],
        },
        commonEventObject: {
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            ...baseProcessInputs(),
            SelectFiles: { stringInputs: { value: ['drive-file-002'] } }, // only file 2 checked
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: processPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);
      expect(body.action?.notification).toBeUndefined();
      expect(body.action?.navigations?.[0]?.pushCard?.header?.title).toBe(
        'Communication Project Filed'
      );
    });

    it('executes processDocument action when payload passes canonical document type key directly', async () => {

      const processPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: [
            {
              id: 'drive-file-002',
              title: 'Proposal_Draft.pdf',
              mimeType: 'application/pdf',
            },
          ],
        },
        commonEventObject: {
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            ...baseProcessInputs(),
            SelectFiles: {
              stringInputs: { value: ['drive-file-002'] },
            },
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: processPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);

      expect([...Value.Errors(GoogleWorkspaceActionResponseSchema, body)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);
      expect(body.action?.notification).toBeUndefined();
      expect(body.action?.navigations?.[0]?.pushCard?.header?.title).toBe(
        'Communication Project Filed'
      );

      expect(mockDocumentService.processDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'communication-project',
          space: {
            id: 'space-projects-1',
            typeId: 'projects',
            name: 'Active Projects',
            abstractStorageId: 'folder-projects-1',
          },
        }),
        'onSubmit'
      );
    });

    it('handles document processing validation errors, returning an updateCard that structurally adheres to schema with Document Type selection block and error feedback', async () => {
      mockDocumentService.processDocument.mockResolvedValueOnce({
        success: false,
        errors: ['Contact name is required', 'Date format invalid'],
      });

      const processPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: [
            {
              id: 'drive-file-001',
              title: 'Sample.pdf',
              mimeType: 'application/pdf',
            },
          ],
        },
        commonEventObject: {
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            ...baseProcessInputs(),
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: processPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);

      // Structurally validate full action response against schema
      expect([...Value.Errors(GoogleWorkspaceActionResponseSchema, body)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      // Verify updateCard navigation action
      const updateCard = body.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();

      // Structurally validate every field of updateCard against GoogleWorkspaceCardSchema
      expect([...Value.Errors(GoogleWorkspaceCardSchema, updateCard)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceCardSchema, updateCard)).toBe(true);

      // Validate header against GoogleWorkspaceHeaderSchema
      expect([...Value.Errors(GoogleWorkspaceHeaderSchema, updateCard.header)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceHeaderSchema, updateCard.header)).toBe(true);
      expect(updateCard.header.title).toBe('INC-IO Engine');

      // Validate every section conforms to GoogleWorkspaceSectionSchema
      for (const section of updateCard.sections) {
        expect([...Value.Errors(GoogleWorkspaceSectionSchema, section)]).toHaveLength(0);
        expect(Value.Check(GoogleWorkspaceSectionSchema, section)).toBe(true);
      }

      // Assert Document Type selection block is present and structurally intact
      const docTypeSection = findSection(updateCard.sections, 'Document Type');
      expect(docTypeSection).toBeDefined();
      expect(docTypeSection?.widgets).toHaveLength(3);

      const spaceTypeWidget = findWidget(docTypeSection, 'SelectDocumentSpaceType');
      expect(spaceTypeWidget?.selectionInput?.type).toBe('DROPDOWN');
      expect(spaceTypeWidget?.selectionInput?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: 'Projects', value: 'projects', selected: true }),
        ])
      );

      const spaceWidget = findWidget(docTypeSection, getDocumentSpaceWidgetName('projects'));
      expect(spaceWidget?.textInput?.name).toBe('SelectDocumentSpace_projects');

      const docTypeWidget = findWidget(docTypeSection, getDocumentTypeWidgetName('projects'));
      expect(docTypeWidget?.selectionInput?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: 'communication-project', selected: true }),
        ])
      );

      // Assert validation error feedback is rendered
      const errorSection = updateCard.sections.find((s: SectionStub) =>
        s.widgets.some((w) => w.textParagraph?.text?.includes('Validation Errors:'))
      );
      expect(errorSection).toBeDefined();
      const errorWidget = errorSection?.widgets.find((w: WidgetStub) =>
        w.textParagraph?.text?.includes('Validation Errors:')
      );
      expect(errorWidget?.textParagraph?.text).toContain('Contact name is required');
      expect(errorWidget?.textParagraph?.text).toContain('Date format invalid');

      // Verify zero real network calls occurred
      expect(driveNetworkSpy).not.toHaveBeenCalled();
      expect(oauthNetworkSpy).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('aborts submission and returns pre-submit validation error card when submitting processDocument without selected items and allowEmptySourceFiles is false', async () => {
      const localManifestProvider = new AppManifestProvider({
        manifestPath: path.resolve(__dirname, '../../assets/manifest.json'),
      });
      const originalRead = localManifestProvider.readParsedSchema.bind(localManifestProvider);
      vi.spyOn(localManifestProvider, 'readParsedSchema').mockImplementation(
        async (relPath: string) => {
          const parsed = (await originalRead(relPath)) as Record<string, unknown>;
          return relPath.includes('communication-project')
            ? { ...parsed, allowEmptySourceFiles: false }
            : parsed;
        }
      );

      const localApp = createApp({
        manifestProvider: localManifestProvider,
        authVerifier: mockAuthVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: {
          getFile: (fileId: string) => mockDriveService.getFile(fileId),
          listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
        },
        documentService: mockDocumentService,
      });
      await localApp.initialize();

      const processPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        commonEventObject: {
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            ...baseProcessInputs(),
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(localApp.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: processPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);

      expect([...Value.Errors(GoogleWorkspaceActionResponseSchema, body)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const updateCard = body.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();

      const errorSection = updateCard.sections.find((s: SectionStub) =>
        s.widgets.some((w) => w.textParagraph?.text?.includes('Validation Errors:'))
      );
      expect(errorSection).toBeDefined();
      const errorWidget = errorSection?.widgets.find((w: WidgetStub) =>
        w.textParagraph?.text?.includes('Validation Errors:')
      );
      expect(errorWidget?.textParagraph?.text).toContain('Please select at least one file in Google Drive to process.');

      expect(mockDocumentService.processDocument).not.toHaveBeenCalled();
    });

    it('succeeds and calls documentService with sourceFiles: [] when submitting processDocument without selected items for communication-project (allowEmptySourceFiles: true)', async () => {
      const processPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        commonEventObject: {
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            ...baseProcessInputs(),
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: processPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);

      expect([...Value.Errors(GoogleWorkspaceActionResponseSchema, body)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      expect(body.action?.notification).toBeUndefined();
      expect(body.action?.navigations?.[0]?.pushCard?.header?.title).toBe(
        'Communication Project Filed'
      );
      expect(mockDocumentService.processDocument).toHaveBeenCalledTimes(1);
      expect(mockDocumentService.processDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'communication-project',
        }),
        'onSubmit'
      );
    });

    it('handles document processing exceptions gracefully, returning an updateCard with error message adhering to schema', async () => {
      mockDocumentService.processDocument.mockRejectedValueOnce(
        new Error('Document processing pipeline failure')
      );

      const processPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: [
            {
              id: 'drive-file-001',
              title: 'Sample.pdf',
              mimeType: 'application/pdf',
            },
          ],
        },
        commonEventObject: {
          parameters: {
            action: 'processDocument',
          },
          formInputs: {
            ...baseProcessInputs(),
            [getDocumentTypeWidgetName('projects')]: {
              stringInputs: { value: ['communication-project'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: processPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);

      expect([...Value.Errors(GoogleWorkspaceActionResponseSchema, body)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const updateCard = body.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();
      expect([...Value.Errors(GoogleWorkspaceCardSchema, updateCard)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceCardSchema, updateCard)).toBe(true);

      const errorSection = updateCard.sections.find((s: SectionStub) =>
        s.widgets.some((w) => w.textParagraph?.text?.includes('Document processing pipeline failure'))
      );
      expect(errorSection).toBeDefined();
    });

    it('structurally validates pushCard action from drive-items-selected against schema, confirming every field of Document Type selection block and card output adheres strictly', async () => {
      const triggerPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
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

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: triggerPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);

      // 1. Structurally validate whole response against GoogleWorkspaceActionResponseSchema
      expect([...Value.Errors(GoogleWorkspaceActionResponseSchema, body)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      // 2. Structurally validate pushCard against GoogleWorkspaceCardSchema
      const pushCard = body.action?.navigations?.[0]?.pushCard;
      expect(pushCard).toBeDefined();
      expect([...Value.Errors(GoogleWorkspaceCardSchema, pushCard)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceCardSchema, pushCard)).toBe(true);

      // 3. Structurally validate card header
      expect([...Value.Errors(GoogleWorkspaceHeaderSchema, pushCard.header)]).toHaveLength(0);
      expect(Value.Check(GoogleWorkspaceHeaderSchema, pushCard.header)).toBe(true);

      // 4. Structurally validate every section
      for (const section of pushCard.sections) {
        expect([...Value.Errors(GoogleWorkspaceSectionSchema, section)]).toHaveLength(0);
        expect(Value.Check(GoogleWorkspaceSectionSchema, section)).toBe(true);
      }

      // 5. Validate Document Type selection block
      const docTypeSection = findSection(pushCard.sections, 'Document Type');
      expect(docTypeSection).toBeDefined();
      expect(docTypeSection?.widgets).toHaveLength(3);

      const spaceTypeWidget = findWidget(docTypeSection, 'SelectDocumentSpaceType');
      expect(spaceTypeWidget?.selectionInput?.type).toBe('DROPDOWN');
      expect(spaceTypeWidget?.selectionInput?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: 'Projects', value: 'projects', selected: true }),
          expect.objectContaining({ text: 'Proposals', value: 'proposals' }),
        ])
      );

      const spaceWidget = findWidget(docTypeSection, getDocumentSpaceWidgetName('projects'));
      expect(spaceWidget?.textInput?.name).toBe('SelectDocumentSpace_projects');

      const docTypeWidget = findWidget(docTypeSection, getDocumentTypeWidgetName('projects'));
      expect(docTypeWidget?.selectionInput?.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: 'communication-project', selected: true }),
        ])
      );

      // 6. Verify Process Document action button is present and points to processDocument action
      const docDataSection = pushCard.sections.find((s: SectionStub) => s.header === 'Document Data');
      expect(docDataSection).toBeDefined();
      const processButtonWidget = docDataSection?.widgets.find(
        (w: WidgetStub & { buttonList?: { buttons: Array<{ text: string; onClick?: { action?: { function?: string; parameters?: Array<{ key: string; value: string }> } } }> } }) =>
          w.buttonList?.buttons.some((b) => b.text === 'Process Document')
      );
      expect(processButtonWidget).toBeDefined();

      const button = (processButtonWidget as { buttonList: { buttons: Array<{ text: string; onClick?: { action?: { function?: string; parameters?: Array<{ key: string; value: string }> } } }> } }).buttonList.buttons.find(
        (b) => b.text === 'Process Document'
      );
      expect(button?.onClick?.action?.function).toBe(`${DEFAULT_WORKSPACE_BASE_URL}/workspace/action`);
      expect(button?.onClick?.action?.parameters).toEqual(
        expect.arrayContaining([{ key: 'action', value: 'processDocument' }])
      );
    });
  });

  describe('End-to-End Action URL Resolution & Space Collection Errors', () => {
    it('resolves all action routes to fully-qualified HTTPS URLs when incoming request headers contain x-forwarded-proto and x-forwarded-host', async () => {
      const triggerPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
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

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer valid-e2e-token',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'workspace-addon.prod.run.app',
        },
        payload: triggerPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const pushCard = body.action!.navigations![0].pushCard;

      // 1. Check Document Type Selection dropdown onChangeAction
      const docTypeSection = findSection(pushCard.sections, 'Document Type');
      expect(docTypeSection).toBeDefined();

      const spaceTypeWidget = findWidget(docTypeSection, 'SelectDocumentSpaceType');
      expect(
        (spaceTypeWidget?.selectionInput as { onChangeAction?: { function: string } })?.onChangeAction?.function
      ).toBe('https://workspace-addon.prod.run.app/workspace/action');

      const docTypeWidget = findWidget(docTypeSection, getDocumentTypeWidgetName('projects'));
      expect(
        (docTypeWidget?.selectionInput as { onChangeAction?: { function: string } })?.onChangeAction?.function
      ).toBe('https://workspace-addon.prod.run.app/workspace/action');

      // 2. Check Process Document button onClick action
      const docDataSection = findSection(pushCard.sections, 'Document Data');
      const processButtonWidget = docDataSection?.widgets.find(
        (w: WidgetStub & { buttonList?: { buttons: Array<{ text: string; onClick?: { action?: { function?: string } } }> } }) =>
          w.buttonList?.buttons.some((b) => b.text === 'Process Document')
      );
      expect(processButtonWidget).toBeDefined();

      const button = (processButtonWidget as { buttonList: { buttons: Array<{ text: string; onClick?: { action?: { function?: string } } }> } }).buttonList.buttons.find(
        (b) => b.text === 'Process Document'
      );
      expect(button?.onClick?.action?.function).toBe('https://workspace-addon.prod.run.app/workspace/action');
    });

    it('resolves all action routes to fully-qualified HTTPS URLs during onSpaceTypeChange updateCard response when proxy headers are present', async () => {
      const spaceChangePayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        commonEventObject: {
          parameters: {
            action: 'onSpaceTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['proposals'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'workspace-addon.prod.run.app',
        },
        payload: spaceChangePayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const updateCard = body.action!.navigations![0].updateCard;
      expect(updateCard).toBeDefined();

      // 1. Check Document Type Selection dropdown onChangeAction
      const docTypeSection = findSection(updateCard.sections, 'Document Type');
      expect(docTypeSection).toBeDefined();

      const spaceTypeWidget = findWidget(docTypeSection, 'SelectDocumentSpaceType');
      expect(
        (spaceTypeWidget?.selectionInput as { onChangeAction?: { function: string } })?.onChangeAction?.function
      ).toBe('https://workspace-addon.prod.run.app/workspace/action');

      const docTypeWidget = findWidget(docTypeSection, getDocumentTypeWidgetName('proposals'));
      expect(
        (docTypeWidget?.selectionInput as { onChangeAction?: { function: string } })?.onChangeAction?.function
      ).toBe('https://workspace-addon.prod.run.app/workspace/action');

      // 2. Check Document Data section actions (e.g. processDocument button)
      const docDataSection = findSection(updateCard.sections, 'Document Data');
      expect(docDataSection).toBeDefined();
      const buttonWidget = docDataSection?.widgets.find(
        (w: WidgetStub) => w.buttonList?.buttons.some((b) => b.text === 'Process Document')
      );
      expect(buttonWidget).toBeDefined();
      const processButton = buttonWidget?.buttonList?.buttons.find((b) => b.text === 'Process Document');
      expect(processButton?.onClick?.action?.function).toBe('https://workspace-addon.prod.run.app/workspace/action');
    });

    it('resolves action routes using standalone host header during onSpaceTypeChange request', async () => {
      const spaceChangePayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        commonEventObject: {
          parameters: {
            action: 'onSpaceTypeChange',
          },
          formInputs: {
            SelectDocumentSpaceType: {
              stringInputs: { value: ['proposals'] },
            },
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
          host: 'standalone-host.internal.app',
        },
        payload: spaceChangePayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const updateCard = body.action!.navigations![0].updateCard;
      expect(updateCard).toBeDefined();

      const docTypeSection = findSection(updateCard.sections, 'Document Type');
      const spaceTypeWidget = findWidget(docTypeSection, 'SelectDocumentSpaceType');
      expect(
        (spaceTypeWidget?.selectionInput as { onChangeAction?: { function: string } })?.onChangeAction?.function
      ).toBe('https://standalone-host.internal.app/workspace/action');
    });

    it('resolves action routes using process.env.APP_BASE_URL when forwarded headers are not present', async () => {
      const originalEnv = process.env.APP_BASE_URL;
      process.env.APP_BASE_URL = 'https://env-addon.internal.net';

      try {
        const response = await injectWorkspaceRequest(app.server, {
          method: 'POST',
          url: '/workspace/drive-items-selected',
          headers: {
            authorization: 'Bearer valid-e2e-token',
          },
          payload: {
            drive: {
              selectedItems: [{ id: 'drive-file-001', title: 'File.pdf' }],
            },
          },
        });

        expect(response.statusCode).toBe(200);
        const body = JSON.parse(response.payload);
        const pushCard = body.action!.navigations![0].pushCard;

        const docTypeSection = findSection(pushCard.sections, 'Document Type');
        const spaceTypeWidget = findWidget(docTypeSection, 'SelectDocumentSpaceType');
        expect(
          (spaceTypeWidget?.selectionInput as { onChangeAction?: { function: string } })?.onChangeAction?.function
        ).toBe('https://env-addon.internal.net/workspace/action');
      } finally {
        if (originalEnv !== undefined) {
          process.env.APP_BASE_URL = originalEnv;
        } else {
          delete process.env.APP_BASE_URL;
        }
      }
    });

    it('surfaces error in Status Message section when storageAdapter fails to fetch space collection', async () => {
      mockStorageAdapter.fetchSpaces = vi
        .fn()
        .mockRejectedValueOnce(new Error('Google Drive 403: Insufficient permissions for shared drive'));

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: {
          authorizationEventObject: {
            userOAuthToken: 'ya29.sample-e2e-token',
          },
          drive: {
            selectedItems: [{ id: 'drive-file-001', title: 'File.pdf' }],
          },
        },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);

      const pushCard = body.action!.navigations![0].pushCard;

      // Status Message section should be rendered with the error
      const statusSection = pushCard.sections.find((s: SectionStub) =>
        s.widgets.some((w) =>
          w.textParagraph?.text?.includes('Google Drive 403: Insufficient permissions for shared drive')
        )
      );
      expect(statusSection).toBeDefined();
      expect(statusSection?.widgets[0]?.textParagraph?.text).toContain('Validation Errors:');
      expect(statusSection?.widgets[0]?.textParagraph?.text).toContain(
        'Google Drive 403: Insufficient permissions for shared drive'
      );

      // Remaining functional sections still render cleanly
      const docTypeSection = findSection(pushCard.sections, 'Document Type');
      expect(docTypeSection).toBeDefined();

      const docDataSection = findSection(pushCard.sections, 'Document Data');
      expect(docDataSection).toBeDefined();
    });

    it('emits { popToRoot: true } paired with { updateCard } when clicking Start Over after processDocument (#382)', async () => {
      const startOverPayload = {
        authorizationEventObject: {
          userOAuthToken: 'ya29.sample-e2e-token',
        },
        drive: {
          selectedItems: [
            { id: 'drive-file-001', title: 'Q4_Strategy_Plan.pdf', mimeType: 'application/pdf' },
          ],
        },
        commonEventObject: {
          parameters: {
            action: 'startOver',
          },
        },
      };

      const response = await injectWorkspaceRequest(app.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: {
          authorization: 'Bearer valid-e2e-token',
        },
        payload: startOverPayload,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, body)).toBe(true);
      expect(body.action?.navigations).toHaveLength(2);
      expect(body.action?.navigations?.[0]).toEqual({ popToRoot: true });
      const freshCard = body.action?.navigations?.[1]?.updateCard;
      expect(freshCard?.header?.title).toBe('INC-IO Engine');
      expect(findSection(freshCard.sections, 'Document Data')).toBeDefined();
    });
  });

  describe('Compiled Artifact Cache Multi-Turn E2E (#465)', () => {
    function createSubmittalFfeSheetsMock(manifestPath: string): GoogleSheetsClient {
      const statuses = [['Status'], ['Open'], ['Closed'], ['---']];
      const actions = [
        ['Key', 'Name', 'Suffix', 'Order'],
        ['REC', 'Received', '', '1'],
        ['REF', 'Referred', '_REF', '2'],
        ['---', '', '', ''],
      ];
      const contacts = [
        ['Type', 'Key', 'Name', 'Aliases'],
        ['INC', 'INC', 'INC Architecture & Design', ''],
        ['---', '', '', ''],
      ];
      const vendors = [
        ['Type', 'Key', 'Name', 'Aliases'],
        ['Casegoods', 'BM', 'Berman Falk', ''],
        ['---', '', '', ''],
      ];
      const specs = [
        ['Tag', 'Title', 'Aliases'],
        ['CG104', 'BED - KING', ''],
        ['---', '', ''],
      ];
      const logRows = [
        [
          'Status',
          'Spec Tag',
          'Related Tag',
          'Revision',
          'Spec Title',
          'Vendor',
          'Date',
          'Contact',
          'Action',
          'Notes',
          'Calc Link',
        ],
        ['<--->', '', '', '', '', '', '', '', '', '', ''],
      ];

      return new GoogleSheetsClient({
        sheets: {
          spreadsheets: {
            get: vi.fn().mockImplementation(async ({ spreadsheetId }: { spreadsheetId: string }) => ({
              data: {
                spreadsheetId,
                sheets: [
                  { properties: { sheetId: 102, title: 'Submittal FF&E' } },
                  { properties: { sheetId: 104, title: '_Config Submittal FF&E' } },
                ],
                namedRanges: [
                  {
                    namedRangeId: 'nr-ffe-log',
                    name: 'Log_Submittal_FFE',
                    range: {
                      sheetId: 102,
                      startRowIndex: 2,
                      endRowIndex: 10,
                      startColumnIndex: 0,
                      endColumnIndex: 11,
                    },
                  },
                  {
                    namedRangeId: 'nr-ffe-statuses',
                    name: 'Options_Submittal_FFE_Statuses',
                    range: {
                      sheetId: 104,
                      startRowIndex: 2,
                      endRowIndex: 2 + statuses.length,
                      startColumnIndex: 0,
                      endColumnIndex: 1,
                    },
                  },
                  {
                    namedRangeId: 'nr-ffe-actions',
                    name: 'Options_Submittal_FFE_Actions',
                    range: {
                      sheetId: 104,
                      startRowIndex: 2,
                      endRowIndex: 2 + actions.length,
                      startColumnIndex: 2,
                      endColumnIndex: 6,
                    },
                  },
                  {
                    namedRangeId: 'nr-ffe-contacts',
                    name: 'Options_Submittal_FFE_Contacts',
                    range: {
                      sheetId: 104,
                      startRowIndex: 2,
                      endRowIndex: 2 + contacts.length,
                      startColumnIndex: 7,
                      endColumnIndex: 11,
                    },
                  },
                  {
                    namedRangeId: 'nr-ffe-vendors',
                    name: 'Options_Submittal_FFE_Vendors',
                    range: {
                      sheetId: 104,
                      startRowIndex: 2,
                      endRowIndex: 2 + vendors.length,
                      startColumnIndex: 11,
                      endColumnIndex: 15,
                    },
                  },
                  {
                    namedRangeId: 'nr-ffe-specs',
                    name: 'Options_Submittal_FFE_Specs',
                    range: {
                      sheetId: 104,
                      startRowIndex: 2,
                      endRowIndex: 2 + specs.length,
                      startColumnIndex: 15,
                      endColumnIndex: 18,
                    },
                  },
                ],
              },
            })),
            batchUpdate: vi.fn().mockResolvedValue({ data: {} }),
            values: {
              get: vi.fn().mockResolvedValue({ data: { values: logRows } }),
              batchGet: vi.fn().mockImplementation(
                async ({ ranges }: { ranges?: string[] }) => ({
                  data: {
                    spreadsheetId: 'ffe-log-e2e-1',
                    valueRanges: (ranges ?? []).map((r) => {
                      if (r.includes('_Config Submittal FF&E')) {
                        if (r.includes('!A3:')) return { range: r, values: statuses };
                        if (r.includes('!C3:')) return { range: r, values: actions };
                        if (r.includes('!H3:')) return { range: r, values: contacts };
                        if (r.includes('!L3:')) return { range: r, values: vendors };
                        if (r.includes('!P3:')) return { range: r, values: specs };
                      }
                      if (r.includes('Submittal FF&E')) {
                        return { range: r, values: logRows };
                      }
                      return { range: r, values: [] };
                    }),
                  },
                })
              ),
              update: vi.fn().mockResolvedValue({ data: {} }),
            },
          },
        } as unknown as NonNullable<GoogleSheetsClientOptions['sheets']>,
        configProvider: new AppManifestProvider({ manifestPath }),
      });
    }

    it('hydrates all registries from real manifest, runs multi-turn Workspace Addon requests against frozen artifacts, uses shared HandlebarsAdapter, consumes precomputed evaluationOrder, and validates dynamic/LinkedField inputs through DocumentService', async () => {
      const manifestPath = path.resolve(__dirname, '../../assets/manifest.json');
      const realManifestProvider = new AppManifestProvider({ manifestPath });
      const getRawManifestSpy = vi.spyOn(realManifestProvider, 'getRawManifest');
      const readParsedSchemaSpy = vi.spyOn(realManifestProvider, 'readParsedSchema');
      const computeOrderSpy = vi.spyOn(jsonLogicGraph, 'computeEvaluationOrder');
      const getFieldValidatorSpy = vi.spyOn(CompiledSchemaRegistry.prototype, 'getFieldValidator');
      const seenHandlebars = new Set<HandlebarsAdapter>();
      const origEval = HandlebarsAdapter.prototype.evaluate;
      const evalSpy = vi
        .spyOn(HandlebarsAdapter.prototype, 'evaluate')
        .mockImplementation(function (this: HandlebarsAdapter, tpl: string, ctx: Record<string, unknown>) {
          seenHandlebars.add(this);
          return origEval.call(this, tpl, ctx);
        });

      const sheetsClient = createSubmittalFfeSheetsMock(manifestPath);
      vi.spyOn(GoogleDriveClient.prototype, 'searchFiles').mockResolvedValue([
        {
          id: 'ffe-log-e2e-1',
          name: 'Active Projects Document Log',
          mimeType: 'application/vnd.google-apps.spreadsheet',
        },
      ]);
      vi.spyOn(GoogleDriveClient.prototype, 'getFile').mockResolvedValue({
        id: 'drive-file-ffe-1',
        name: 'CG104-0 Berman Falk.pdf',
        mimeType: 'application/pdf',
        parents: ['root'],
        webViewLink: 'https://drive.google.com/file/d/drive-file-ffe-1/view',
      });
      vi.spyOn(GoogleDriveClient.prototype, 'resolveFolderPath').mockResolvedValue({
        id: 'resolved-folder-ffe-1',
        name: 'CG104',
        parents: ['root'],
      });
      vi.spyOn(GoogleDriveClient.prototype, 'findOrCreateFolder').mockResolvedValue({
        id: 'resolved-folder-ffe-1',
        name: 'CG104',
        parents: ['root'],
      });
      vi.spyOn(GoogleDriveClient.prototype, 'move').mockResolvedValue({
        id: 'drive-file-ffe-1',
        name: 'CG104-0 Berman Falk - 260921 INC_REF.pdf',
        parents: ['resolved-folder-ffe-1'],
        webViewLink: 'https://drive.google.com/file/d/drive-file-ffe-1/view',
      });
      vi.spyOn(GoogleDriveClient.prototype, 'rename').mockResolvedValue({
        id: 'drive-file-ffe-1',
        name: 'CG104-0 Berman Falk - 260921 INC_REF.pdf',
        parents: ['resolved-folder-ffe-1'],
        webViewLink: 'https://drive.google.com/file/d/drive-file-ffe-1/view',
      });

      const realApp = createApp({
        manifestProvider: realManifestProvider,
        authVerifier: mockAuthVerifier,
        storageAdapter: mockStorageAdapter,
        driveService: mockDriveService,
        driveContextClient: {
          getFile: (fileId: string) => mockDriveService.getFile(fileId),
          listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
        },
        sheetsClient,
      });

      await realApp.initialize();

      // 1. Verify startup hydration froze static artifacts and populated registries
      const loadedDocTypes = await realApp.documentSchemaRegistry.loadAll();
      expect(Object.isFrozen(loadedDocTypes)).toBe(true);
      const ffeDocType = loadedDocTypes.find((d) => d.key === 'submittal-ffe');
      expect(ffeDocType).toBeDefined();
      expect(Object.isFrozen(ffeDocType)).toBe(true);
      expect(Object.isFrozen(ffeDocType!.documentUiSchema)).toBe(true);
      expect(
        (ffeDocType!.documentUiSchema as { evaluationOrder?: readonly string[] }).evaluationOrder
      ).toBeDefined();
      expect(realApp.compiledSchemaRegistry?.get('submittal-ffe')).toBeDefined();
      expect(realApp.compiledSchemaRegistry?.getFieldValidator?.('submittal-ffe', 'specTag')).toBeDefined();

      const rawManifestCallsAtBoot = getRawManifestSpy.mock.calls.length;
      const readSchemaCallsAtBoot = readParsedSchemaSpy.mock.calls.length;
      expect(rawManifestCallsAtBoot).toBeGreaterThan(0);
      expect(readSchemaCallsAtBoot).toBeGreaterThan(0);

      // Reset computeOrderSpy after startup hydration so we only observe request-time calls
      computeOrderSpy.mockClear();

      // Turn 1: Initial drive-items-selected
      const turn1Res = await injectWorkspaceRequest(realApp.server, {
        method: 'POST',
        url: '/workspace/drive-items-selected',
        headers: { authorization: 'Bearer valid-e2e-token' },
        payload: {
          authorizationEventObject: { userOAuthToken: 'ya29.sample-e2e-token' },
          drive: {
            selectedItems: [
              { id: 'drive-file-ffe-1', title: 'CG104-0 Berman Falk.pdf', mimeType: 'application/pdf' },
            ],
          },
        },
      });
      expect(turn1Res.statusCode).toBe(200);
      const turn1Body = JSON.parse(turn1Res.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, turn1Body)).toBe(true);

      // Turn 2: Switch document type to submittal-ffe
      const turn2Res = await injectWorkspaceRequest(realApp.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-e2e-token' },
        payload: {
          authorizationEventObject: { userOAuthToken: 'ya29.sample-e2e-token' },
          drive: {
            selectedItems: [
              { id: 'drive-file-ffe-1', title: 'CG104-0 Berman Falk.pdf', mimeType: 'application/pdf' },
            ],
          },
          commonEventObject: {
            parameters: { action: 'onDocumentTypeChange' },
            formInputs: {
              SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
              [getDocumentSpaceWidgetName('projects')]: { stringInputs: { value: ['Active Projects'] } },
              [getDocumentTypeWidgetName('projects')]: { stringInputs: { value: ['submittal-ffe'] } },
            },
          },
        },
      });
      expect(turn2Res.statusCode).toBe(200);
      const turn2Body = JSON.parse(turn2Res.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, turn2Body)).toBe(true);
      expect(turn2Body.action?.navigations?.[0]?.updateCard).toBeDefined();

      // Turn 3: onFormChange on submittal-ffe -> evaluateFormChange consumes precomputed evaluationOrder
      const turn3Res = await injectWorkspaceRequest(realApp.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-e2e-token' },
        payload: {
          authorizationEventObject: { userOAuthToken: 'ya29.sample-e2e-token' },
          drive: {
            selectedItems: [
              { id: 'drive-file-ffe-1', title: 'CG104-0 Berman Falk.pdf', mimeType: 'application/pdf' },
            ],
          },
          commonEventObject: {
            parameters: { action: 'onFormChange', previousSpaceId: 'space-projects-1' },
            formInputs: {
              SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
              [getDocumentSpaceWidgetName('projects')]: { stringInputs: { value: ['Active Projects'] } },
              [getDocumentTypeWidgetName('projects')]: { stringInputs: { value: ['submittal-ffe'] } },
              [getDocumentInfoWidgetName('specTag', 'submittal-ffe')]: {
                stringInputs: { value: ['CG104'] },
              },
            },
          },
        },
      });
      expect(turn3Res.statusCode).toBe(200);
      expect(computeOrderSpy).not.toHaveBeenCalled();

      // Turn 4: processDocument with invalid dynamic option (status: 'InvalidStatus') & LinkedField source (specTag: '   ')
      // Exercises real DocumentService + CompiledSchemaRegistry pre-compiled validators
      const turn4Res = await injectWorkspaceRequest(realApp.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-e2e-token' },
        payload: {
          authorizationEventObject: { userOAuthToken: 'ya29.sample-e2e-token' },
          drive: {
            selectedItems: [
              { id: 'drive-file-ffe-1', title: 'CG104-0 Berman Falk.pdf', mimeType: 'application/pdf' },
            ],
          },
          commonEventObject: {
            parameters: { action: 'processDocument' },
            formInputs: {
              SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
              [getDocumentSpaceWidgetName('projects')]: { stringInputs: { value: ['Active Projects'] } },
              [getDocumentTypeWidgetName('projects')]: { stringInputs: { value: ['submittal-ffe'] } },
              SelectFiles: { stringInputs: { value: ['drive-file-ffe-1'] } },
              [getDocumentInfoWidgetName('status', 'submittal-ffe')]: {
                stringInputs: { value: ['InvalidStatus'] },
              },
              [getDocumentInfoWidgetName('specTag', 'submittal-ffe')]: {
                stringInputs: { value: ['   '] },
              },
              [getDocumentInfoWidgetName('revision', 'submittal-ffe')]: {
                stringInputs: { value: ['0'] },
              },
              [getDocumentInfoWidgetName('specTitle', 'submittal-ffe')]: {
                stringInputs: { value: ['BED - KING'] },
              },
              [getDocumentInfoWidgetName('vendor', 'submittal-ffe')]: {
                stringInputs: { value: ['BM'] },
              },
              [getDocumentInfoWidgetName('date', 'submittal-ffe')]: {
                stringInputs: { value: ['260921'] },
              },
              [getDocumentInfoWidgetName('contact', 'submittal-ffe')]: {
                stringInputs: { value: ['INC'] },
              },
              [getDocumentInfoWidgetName('action', 'submittal-ffe')]: {
                stringInputs: { value: ['REF'] },
              },
            },
          },
        },
      });
      expect(turn4Res.statusCode).toBe(200);
      const turn4Body = JSON.parse(turn4Res.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, turn4Body)).toBe(true);
      expect(getFieldValidatorSpy).toHaveBeenCalledWith('submittal-ffe', 'specTag');
      const turn4Card = turn4Body.action?.navigations?.[0]?.updateCard;
      expect(turn4Card).toBeDefined();
      const turn4StatusSection = turn4Card.sections.find((s: SectionStub) =>
        s.widgets.some((w) => w.textParagraph?.text?.includes('Validation Errors:'))
      );
      expect(turn4StatusSection).toBeDefined();

      // Turn 5: processDocument with valid dynamic & LinkedField values -> renders successCard via shared HandlebarsAdapter
      const turn5Res = await injectWorkspaceRequest(realApp.server, {
        method: 'POST',
        url: '/workspace/action',
        headers: { authorization: 'Bearer valid-e2e-token' },
        payload: {
          authorizationEventObject: { userOAuthToken: 'ya29.sample-e2e-token' },
          drive: {
            selectedItems: [
              { id: 'drive-file-ffe-1', title: 'CG104-0 Berman Falk.pdf', mimeType: 'application/pdf' },
            ],
          },
          commonEventObject: {
            parameters: { action: 'processDocument' },
            formInputs: {
              SelectDocumentSpaceType: { stringInputs: { value: ['projects'] } },
              [getDocumentSpaceWidgetName('projects')]: { stringInputs: { value: ['Active Projects'] } },
              [getDocumentTypeWidgetName('projects')]: { stringInputs: { value: ['submittal-ffe'] } },
              SelectFiles: { stringInputs: { value: ['drive-file-ffe-1'] } },
              [getDocumentInfoWidgetName('status', 'submittal-ffe')]: {
                stringInputs: { value: ['Open'] },
              },
              [getDocumentInfoWidgetName('specTag', 'submittal-ffe')]: {
                stringInputs: { value: ['CG104'] },
              },
              [getDocumentInfoWidgetName('revision', 'submittal-ffe')]: {
                stringInputs: { value: ['0'] },
              },
              [getDocumentInfoWidgetName('specTitle', 'submittal-ffe')]: {
                stringInputs: { value: ['BED - KING'] },
              },
              [getDocumentInfoWidgetName('vendor', 'submittal-ffe')]: {
                stringInputs: { value: ['BM'] },
              },
              [getDocumentInfoWidgetName('date', 'submittal-ffe')]: {
                stringInputs: { value: ['260921'] },
              },
              [getDocumentInfoWidgetName('contact', 'submittal-ffe')]: {
                stringInputs: { value: ['INC'] },
              },
              [getDocumentInfoWidgetName('action', 'submittal-ffe')]: {
                stringInputs: { value: ['REF'] },
              },
            },
          },
        },
      });
      expect(turn5Res.statusCode).toBe(200);
      const turn5Body = JSON.parse(turn5Res.payload);
      expect(Value.Check(GoogleWorkspaceActionResponseSchema, turn5Body)).toBe(true);
      const successCard = turn5Body.action?.navigations?.[0]?.pushCard;
      expect(successCard).toBeDefined();
      expect(successCard.header?.subtitle).toBe('Active Projects');
      expect(JSON.stringify(successCard)).toContain('Berman Falk — BED - KING');

      // Verify zero additional manifest reads occurred after app.initialize(),
      // zero computeEvaluationOrder fallbacks, and single shared HandlebarsAdapter instance
      expect(getRawManifestSpy).toHaveBeenCalledTimes(rawManifestCallsAtBoot);
      expect(readParsedSchemaSpy).toHaveBeenCalledTimes(readSchemaCallsAtBoot);
      expect(computeOrderSpy).not.toHaveBeenCalled();
      expect(evalSpy).toHaveBeenCalled();
      expect(seenHandlebars.size).toBe(1);
    });
  });
});
