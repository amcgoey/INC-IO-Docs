import { describe, it, expect, vi } from 'vitest';
import {
  createUiProcessManagerWiring,
  resolveActionRoute,
  createUiProcessRequestWrapper,
  mapUiViewToWorkspaceUiView,
} from './ui-process-manager.wiring';
import { createGmailPortForToken } from '../features/ui-process-manager/adapters/google-gmail.adapter';
import { CacheStore } from '../infrastructure/cache/cache-store';
import { CacheSession } from '../infrastructure/cache/cache-session';
import { translateUiViewToWorkspaceCard } from '../infrastructure/workspace-addon/translator';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';
import type { DocumentSpaceService } from '../features/document-space/domain';
import type { DocumentService } from '../features/document/domain';
import type {
  SchemaDrivenUiService,
  UiView,
} from '../features/schema-driven-ui/domain';
import type { RawManifestProviderPort } from './schema-driven-ui.wiring';
import { createSchemaDrivenUiWiring } from './schema-driven-ui.wiring';
import { createLookupOptionsWiring } from './lookup-options.wiring';
import type { DocumentLogPort } from '../features/document-log';
import type { OptionsFetcherPort } from '../features/schema-driven-ui/ports';
import type {
  UiProcessOrchestratorPort,
  UiProcessGmailPort,
  UiProcessDocumentLogPort,
} from '../features/ui-process-manager/ports';
import type { GoogleGmailClient } from '../infrastructure/gmail/gmail-client';

import type {
  GoogleWorkspaceActionResponse,
  GoogleWorkspaceSection,
  GoogleWorkspaceWidget,
} from '../infrastructure/workspace-addon/ui-blocks';
import {
  getDocumentTypeWidgetName,
  getDocumentSpaceWidgetName,
} from '../features/schema-driven-ui/blocks/document-type-selection';
import { getDocumentInfoWidgetName } from '../features/schema-driven-ui/blocks/document-info';

describe('ui-process-manager.wiring (CQRS Loop)', () => {
  const mockManifestProvider: RawManifestProviderPort = {
    getRawManifest: vi.fn().mockResolvedValue({
      documentTypes: [
        './document-types/communication-project.json',
        './document-types/communication-proposal.json',
      ],
      configuration: {
        workspace: {
          defaultDocumentType: 'communication-project',
          defaultDocumentSpaceType: 'projects',
        },
      },
    }),
    readParsedSchema: vi.fn().mockImplementation(async (relPath: string) => {
      if (relPath.includes('communication-project')) {
        return {
          key: 'communication-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              { key: 'contact', name: 'Contact', type: 'string' },
              { key: 'date', name: 'Date', type: 'string' },
            ],
          },
          documentUiSchema: {
            layout: ['contact', 'date'],
            fields: {
              contact: { widget: 'textInput', label: 'Contact', onChange: true },
              date: { widget: 'textInput', label: 'Date' },
            },
          },
        };
      }
      if (relPath.includes('communication-proposal')) {
        return {
          key: 'communication-proposal',
          name: 'Communication Proposal',
          documentSchema: {
            fields: [
              { key: 'proposalId', name: 'Proposal ID', type: 'string' },
            ],
          },
          documentUiSchema: {
            layout: ['proposalId'],
            fields: {
              proposalId: { widget: 'textInput', label: 'Proposal ID' },
            },
          },
        };
      }
      return undefined;
    }),
  };

  const mockDocumentSpaceService = {
    getAllTypes: vi.fn().mockReturnValue([
      {
        id: 'projects',
        displayName: 'Projects',
        spaceSchema: { allowedDocumentTypes: ['communication-project'] },
        storageConfig: {},
      },
      {
        id: 'proposals',
        displayName: 'Proposals',
        spaceSchema: { allowedDocumentTypes: ['communication-proposal'] },
        storageConfig: {},
      },
    ]),
    getCollection: vi.fn().mockImplementation(async (typeId: string) => {
      if (typeId === 'proposals') {
        return {
          type: {
            id: 'proposals',
            displayName: 'Proposals',
            spaceSchema: { allowedDocumentTypes: ['communication-proposal'] },
          },
          spaces: [{ id: 'prop-1', name: 'Proposal 2026' }],
        };
      }
      return {
        type: {
          id: 'projects',
          displayName: 'Projects',
          spaceSchema: { allowedDocumentTypes: ['communication-project'] },
        },
        spaces: [
          { id: 'proj-1', name: 'Project Alpha' },
          { id: 'space-folder-xyz', name: 'Folder XYZ' },
          { id: 'new-space-folder-id', name: 'new-space-folder-id' },
        ],
      };
    }),
  } as unknown as DocumentSpaceService;

  const mockConfigProvider = {
    getWorkspaceConfig: vi.fn().mockResolvedValue({
      defaultDocumentSpaceType: 'projects',
      defaultDocumentType: 'communication-project',
    }),
  };

  it('triggers UI reload and defaults Document Type to first allowed type when Space Type changes', async () => {
    const wiring = createUiProcessManagerWiring({
      configProvider: mockConfigProvider,
      documentSpaceService: mockDocumentSpaceService,
      manifestProvider: mockManifestProvider,
    });

    const simulatedContext: WorkspaceExecutionContext = {
      actionName: 'onSpaceTypeChange',
      formData: {
        SelectDocumentSpaceType: 'proposals',
        SelectDocumentType: 'communication-project',
        contact: 'Should be cleared',
      },
    };

    const response = (await wiring.requestScopedWrapper.processUiEvent(simulatedContext)) as GoogleWorkspaceActionResponse;

    // Assert updateCard is returned (UI reload)
    expect(response.action?.navigations?.[0]?.updateCard).toBeDefined();
    const updateCard = response.action!.navigations![0].updateCard!;

    // Find Document Type Selection Section
    const selectionSection = updateCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Type');
    expect(selectionSection).toBeDefined();

    // Verify Document Type defaulted to communication-proposal (first allowed type for proposals)
    const docTypeDropdown = selectionSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) => w.selectionInput?.name === getDocumentTypeWidgetName('proposals')
    )?.selectionInput;
    expect(docTypeDropdown).toBeDefined();
    expect(docTypeDropdown?.items).toHaveLength(1);
    expect(docTypeDropdown?.items?.[0].value).toBe('communication-proposal');
    expect(docTypeDropdown?.items?.[0].text).toBe('Communication Proposal');

    // Find Document Data Section to assert DocumentInfo segment renders active document type widgets
    const dataSection = updateCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Data');
    expect(dataSection).toBeDefined();
    const proposalIdWidget = dataSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) =>
        w.textInput?.name === getDocumentInfoWidgetName('proposalId', 'communication-proposal')
    );
    expect(proposalIdWidget).toBeDefined();
    expect(proposalIdWidget?.textInput?.value).toBeUndefined();

    // Verify previously entered inactive 'contact' widget is not rendered in communication-proposal view
    const contactWidget = dataSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) =>
        w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-project') ||
        w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-proposal')
    );
    expect(contactWidget).toBeUndefined();
  });

  it('retains DocumentInfo segment of formData when Document Type changes', async () => {
    const wiring = createUiProcessManagerWiring({
      configProvider: mockConfigProvider,
      documentSpaceService: mockDocumentSpaceService,
      manifestProvider: mockManifestProvider,
    });

    const simulatedContext: WorkspaceExecutionContext = {
      actionName: 'onDocumentTypeChange',
      formData: {
        SelectDocumentSpaceType: 'projects',
        SelectDocumentSpace: 'Project Alpha',
        SelectDocumentType: 'communication-project',
        [getDocumentInfoWidgetName('contact', 'communication-project')]: 'Entered Contact Value',
        [getDocumentInfoWidgetName('date', 'communication-project')]: '260920',
      },
    };

    const response = (await wiring.requestScopedWrapper.processUiEvent(simulatedContext)) as GoogleWorkspaceActionResponse;

    const updateCard = response.action!.navigations![0].updateCard!;
    const dataSection = updateCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Data');
    expect(dataSection).toBeDefined();

    // Form data must be retained for the document type
    const contactWidget = dataSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) =>
        w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-project')
    );
    const dateWidget = dataSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) =>
        w.textInput?.name === getDocumentInfoWidgetName('date', 'communication-project')
    );
    expect(contactWidget?.textInput?.value).toBe('Entered Contact Value');
    expect(dateWidget?.textInput?.value).toBe('260920');
  });

  it('translates human-readable names into backend keys in write model and resolves display names in read model', async () => {
    const wiring = createUiProcessManagerWiring({
      configProvider: mockConfigProvider,
      documentSpaceService: mockDocumentSpaceService,
      manifestProvider: mockManifestProvider,
    });

    // Client passes human-readable name in SelectDocumentType
    const simulatedContext: WorkspaceExecutionContext = {
      formData: {
        SelectDocumentSpaceType: 'projects',
        SelectDocumentType: 'Communication Project',
      },
    };

    const response = (await wiring.requestScopedWrapper.processUiEvent(simulatedContext)) as GoogleWorkspaceActionResponse;

    const pushCard = response.action!.navigations![0].pushCard!;
    const selectionSection = pushCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Type');
    const docTypeDropdown = selectionSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) => w.selectionInput?.name === getDocumentTypeWidgetName('projects')
    )?.selectionInput;

    expect(docTypeDropdown).toBeDefined();
    // Query model resolved display name: text: "Communication Project", value: "communication-project"
    expect(docTypeDropdown?.items?.[0]).toEqual({
      text: 'Communication Project',
      value: 'communication-project',
      selected: true,
    });

    const spaceWidget = selectionSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) => w.textInput?.name === getDocumentSpaceWidgetName('projects')
    )?.textInput;
    expect(spaceWidget).toBeDefined();
  });

  describe('Declarative defaultDocumentType and defaultDocumentSpaceType across Workspace Add-on HTTP card seam (Ticket #289)', () => {
    const multiTypeSpaceService = {
      getAllTypes: vi.fn().mockReturnValue([
        {
          id: 'projects',
          displayName: 'Projects',
          spaceSchema: {
            // Note: communication-proposal is at index 0, communication-project is at index 1!
            allowedDocumentTypes: ['communication-proposal', 'communication-project'],
            defaultDocumentType: 'communication-project',
          },
          storageConfig: {},
        },
        {
          id: 'proposals',
          displayName: 'Proposals',
          spaceSchema: {
            allowedDocumentTypes: ['communication-project', 'communication-proposal'],
            defaultDocumentType: 'communication-proposal',
          },
          storageConfig: {},
        },
      ]),
      getCollection: vi.fn().mockImplementation(async (typeId: string) => {
        if (typeId === 'proposals') {
          return {
            type: {
              id: 'proposals',
              displayName: 'Proposals',
              spaceSchema: {
                allowedDocumentTypes: ['communication-project', 'communication-proposal'],
                defaultDocumentType: 'communication-proposal',
              },
            },
            spaces: [{ id: 'prop-1', name: 'Proposal Space' }],
          };
        }
        return {
          type: {
            id: 'projects',
            displayName: 'Projects',
            spaceSchema: {
              allowedDocumentTypes: ['communication-proposal', 'communication-project'],
              defaultDocumentType: 'communication-project',
            },
          },
          spaces: [{ id: 'proj-1', name: 'Project Space' }],
        };
      }),
    } as unknown as DocumentSpaceService;

    it('resolves fallback DocumentType on initial card load using spaceSchema.defaultDocumentType when not at index 0', async () => {
      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: multiTypeSpaceService,
        manifestProvider: mockManifestProvider,
      });

      const response = (await wiring.requestScopedWrapper.processUiEvent({})) as GoogleWorkspaceActionResponse;
      expect(response.action?.navigations?.[0]?.pushCard).toBeDefined();
      const pushCard = response.action!.navigations![0].pushCard!;

      const selectionSection = pushCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Type');
      expect(selectionSection).toBeDefined();

      const docTypeDropdown = selectionSection?.widgets?.find(
        (w: GoogleWorkspaceWidget) => w.selectionInput?.name === getDocumentTypeWidgetName('projects')
      )?.selectionInput;
      expect(docTypeDropdown).toBeDefined();

      // Verify communication-project (at index 1) was selected because it is defaultDocumentType
      const selectedItem = docTypeDropdown?.items?.find((i) => i.selected === true);
      expect(selectedItem?.value).toBe('communication-project');

      // Verify Document Data section renders fields for communication-project (contact, date)
      const dataSection = pushCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Data');
      expect(dataSection).toBeDefined();
      const contactWidget = dataSection?.widgets?.find(
        (w: GoogleWorkspaceWidget) => w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-project')
      );
      expect(contactWidget).toBeDefined();
    });

    it('resolves fallback DocumentType on onSpaceTypeChange using target spaceSchema.defaultDocumentType when not at index 0', async () => {
      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: multiTypeSpaceService,
        manifestProvider: mockManifestProvider,
      });

      const simulatedContext: WorkspaceExecutionContext = {
        actionName: 'onSpaceTypeChange',
        formData: {
          SelectDocumentSpaceType: 'proposals',
          SelectDocumentType: 'communication-project',
        },
      };

      const response = (await wiring.requestScopedWrapper.processUiEvent(simulatedContext)) as GoogleWorkspaceActionResponse;
      expect(response.action?.navigations?.[0]?.updateCard).toBeDefined();
      const updateCard = response.action!.navigations![0].updateCard!;

      const selectionSection = updateCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Type');
      expect(selectionSection).toBeDefined();

      const docTypeDropdown = selectionSection?.widgets?.find(
        (w: GoogleWorkspaceWidget) => w.selectionInput?.name === getDocumentTypeWidgetName('proposals')
      )?.selectionInput;
      expect(docTypeDropdown).toBeDefined();

      // For proposals, communication-proposal is at index 1 and defaultDocumentType is communication-proposal
      const selectedItem = docTypeDropdown?.items?.find((i) => i.selected === true);
      expect(selectedItem?.value).toBe('communication-proposal');

      // Verify Document Data section renders proposalId for communication-proposal
      const dataSection = updateCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Data');
      expect(dataSection).toBeDefined();
      const proposalIdWidget = dataSection?.widgets?.find(
        (w: GoogleWorkspaceWidget) => w.textInput?.name === getDocumentInfoWidgetName('proposalId', 'communication-proposal')
      );
      expect(proposalIdWidget).toBeDefined();
    });
  });

  it('handles processDocument through wired documentService returning notification on success', async () => {
    const mockDocService = {
      processDocument: vi.fn().mockResolvedValue({
        success: true,
        outputs: [{ id: 'doc-123' }],
      }),
    } as unknown as DocumentService;

    const wiring = createUiProcessManagerWiring({
      configProvider: mockConfigProvider,
      documentSpaceService: mockDocumentSpaceService,
      manifestProvider: mockManifestProvider,
      documentService: mockDocService,
    });

    const simulatedContext: WorkspaceExecutionContext = {
      actionName: 'processDocument',
      formData: {
        SelectDocumentSpaceType: 'projects',
        SelectDocumentSpace: 'Project Alpha',
        SelectDocumentType: 'Communication Project',
        SelectFiles: 'file-123',
        contact: 'Alice Corp',
        date: '260920',
      },
      userOAuthToken: 'test-oauth-token',
      selectedItems: [{ id: 'file-123' }],
    };

    const response = (await wiring.requestScopedWrapper.processUiEvent(simulatedContext)) as GoogleWorkspaceActionResponse;

    expect(mockDocService.processDocument).toHaveBeenCalledWith(
      {
        type: 'communication-project',
        space: {
          id: 'proj-1',
          name: 'Project Alpha',
          typeId: 'projects',
          abstractStorageId: 'proj-1',
        },
        data: {
          contact: 'Alice Corp',
          date: '260920',
        },
        sourceFiles: [{ id: 'file-123', origin: 'drive' }],
      },
      'onSubmit'
    );

    expect(response.action?.notification).toBeUndefined();
    expect(response.action?.navigations?.[0]?.pushCard?.header.title).toBe(
      'Communication Project Filed'
    );
  });

  it('handles processDocument failure through wired documentService returning error card with validation errors', async () => {
    const mockDocService = {
      processDocument: vi.fn().mockResolvedValue({
        success: false,
        errors: ['Missing required field: contact'],
      }),
    } as unknown as DocumentService;

    const wiring = createUiProcessManagerWiring({
      configProvider: mockConfigProvider,
      documentSpaceService: mockDocumentSpaceService,
      manifestProvider: mockManifestProvider,
      documentService: mockDocService,
    });

    const simulatedContext: WorkspaceExecutionContext = {
      actionName: 'processDocument',
      formData: {
        SelectDocumentSpaceType: 'projects',
        SelectDocumentSpace: 'Project Alpha',
        SelectDocumentType: 'communication-project',
        SelectFiles: 'file-123',
      },
      selectedItems: [{ id: 'file-123' }],
    };

    const response = (await wiring.requestScopedWrapper.processUiEvent(simulatedContext)) as GoogleWorkspaceActionResponse;

    expect(response.action?.navigations?.[0]?.updateCard).toBeDefined();
    const updateCard = response.action!.navigations![0].updateCard!;
    const statusSection = updateCard.sections?.find((s: GoogleWorkspaceSection) =>
      s.widgets?.some((w) => w.textParagraph?.text?.includes('Missing required field: contact'))
    );
    expect(statusSection).toBeDefined();
  });

  it('correctly routes onFormChange actions to /workspace/on-form-change and standard actions to /workspace/action in generated navigation cards', async () => {
    const wiring = createUiProcessManagerWiring({
      configProvider: mockConfigProvider,
      documentSpaceService: mockDocumentSpaceService,
      manifestProvider: mockManifestProvider,
    });

    const simulatedContext: WorkspaceExecutionContext = {
      formData: {
        SelectDocumentSpaceType: 'projects',
        SelectDocumentType: 'communication-project',
      },
    };

    const response = (await wiring.requestScopedWrapper.processUiEvent(simulatedContext)) as GoogleWorkspaceActionResponse;
    const pushCard = response.action!.navigations![0].pushCard!;

    // 1. Verify onSpaceTypeChange on selectionInput is routed to /workspace/action
    const docTypeSection = pushCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Type');
    const spaceTypeWidget = docTypeSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) => w.selectionInput?.name === 'SelectDocumentSpaceType'
    )?.selectionInput;
    expect(spaceTypeWidget?.onChangeAction).toEqual({
      function: '/workspace/action',
      parameters: [{ key: 'action', value: 'onSpaceTypeChange' }],
      loadIndicator: 'SPINNER',
    });

    // 2. Verify contact textInput with onChange: true is routed to /workspace/on-form-change
    const dataSection = pushCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Data');
    const contactWidget = dataSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) =>
        w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-project')
    )?.textInput;
    expect(contactWidget?.onChangeAction).toEqual({
      function: '/workspace/on-form-change',
      parameters: [{ key: 'action', value: 'onFormChange' }],
      loadIndicator: 'SPINNER',
    });

    // 3. Verify processDocument button is routed to /workspace/action
    const buttonListWidget = dataSection?.widgets?.find(
      (w: GoogleWorkspaceWidget) => w.buttonList !== undefined
    )?.buttonList;
    const processButton = buttonListWidget?.buttons.find((b) => b.text === 'Process Document');
    expect(processButton?.onClick).toEqual({
      action: {
        function: '/workspace/action',
        parameters: [{ key: 'action', value: 'processDocument' }],
        loadIndicator: 'SPINNER',
      },
    });
  });

  describe('resolveActionRoute & baseUrl URL resolution in wiring layer', () => {
    it('prepends baseUrl to relative paths and handles slashes cleanly', () => {
      expect(resolveActionRoute('/workspace/action', 'https://example.com')).toBe(
        'https://example.com/workspace/action'
      );
      expect(resolveActionRoute('workspace/action', 'https://example.com')).toBe(
        'https://example.com/workspace/action'
      );
      expect(resolveActionRoute('/workspace/action', 'https://example.com/')).toBe(
        'https://example.com/workspace/action'
      );
      expect(resolveActionRoute('/workspace/action', 'https://example.com///')).toBe(
        'https://example.com/workspace/action'
      );
    });

    it('preserves already fully-qualified HTTPS and HTTP URLs', () => {
      expect(resolveActionRoute('https://my-host.com/workspace/action', 'https://example.com')).toBe(
        'https://my-host.com/workspace/action'
      );
      expect(resolveActionRoute('http://my-host.com/workspace/action', 'https://example.com')).toBe(
        'http://my-host.com/workspace/action'
      );
    });

    it('returns relative route as-is when baseUrl is undefined', () => {
      expect(resolveActionRoute('/workspace/action', undefined)).toBe('/workspace/action');
    });

    it('resolves action URLs to fully-qualified HTTPS URLs when baseUrl is provided in WorkspaceExecutionContext', async () => {
      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
      });

      const simulatedContext: WorkspaceExecutionContext = {
        baseUrl: 'https://addon.wired.com',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentType: 'communication-project',
        },
      };

      const response = (await wiring.requestScopedWrapper.processUiEvent(simulatedContext)) as GoogleWorkspaceActionResponse;
      const pushCard = response.action!.navigations![0].pushCard!;

      const docTypeSection = pushCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Type');
      const spaceTypeWidget = docTypeSection?.widgets?.find(
        (w: GoogleWorkspaceWidget) => w.selectionInput?.name === 'SelectDocumentSpaceType'
      )?.selectionInput;
      expect(spaceTypeWidget?.onChangeAction?.function).toBe(
        'https://addon.wired.com/workspace/action'
      );

      const dataSection = pushCard.sections?.find((s: GoogleWorkspaceSection) => s.header === 'Document Data');
      const contactWidget = dataSection?.widgets?.find(
        (w: GoogleWorkspaceWidget) =>
          w.textInput?.name === getDocumentInfoWidgetName('contact', 'communication-project')
      )?.textInput;
      expect(contactWidget?.onChangeAction?.function).toBe(
        'https://addon.wired.com/workspace/on-form-change'
      );
    });
  });

  describe('createUiProcessRequestWrapper (CQRS Request-Scoped Wrapper)', () => {
    it('forwards executionOutcome on render intent into SchemaDrivenUi.generateView and translates pushed card without notification (#382)', async () => {
      const outcome = {
        success: true,
        workflowName: 'FileCommProject',
        completedStepCount: 1,
        spaceName: 'Project Alpha',
        documentData: { contact: 'Acme' },
        stepResults: [],
        notices: [],
        errors: [],
      };
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'document-success-card',
          documentTypeKey: 'communication-project',
          spaceId: 'proj-1',
          isUpdateCard: false,
          executionOutcome: outcome,
        }),
      };
      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'document-success-card',
          header: { title: 'Communication Project Filed', subtitle: 'Project Alpha' },
          sections: [{ widgets: [{ textParagraph: { text: 'Filed via <b>FileCommProject</b>' } }] }],
        }),
      } as unknown as SchemaDrivenUiService;

      const wrapper = createUiProcessRequestWrapper(mockOrchestrator, mockSchemaDrivenUi);

      const context: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        formData: { some: 'value' },
        baseUrl: 'https://example.com',
      };

      const result = (await wrapper(context)) as GoogleWorkspaceActionResponse;

      expect(mockOrchestrator.processUiEvent).toHaveBeenCalledWith({
        actionName: 'processDocument',
        formData: { some: 'value' },
        parameters: undefined,
        validationErrors: undefined,
        userOAuthToken: undefined,
        selectedItems: undefined,
      });
      expect(mockSchemaDrivenUi.generateView).toHaveBeenCalledWith(
        expect.objectContaining({
          viewId: 'document-success-card',
          documentTypeKey: 'communication-project',
          spaceId: 'proj-1',
          executionOutcome: outcome,
        })
      );
      expect(result.action.notification).toBeUndefined();
      expect(result.action.navigations?.[0]?.pushCard?.header.title).toBe(
        'Communication Project Filed'
      );
    });

    it('intercepts render intent, queries SchemaDrivenUi read module, and translates with baseUrl', async () => {
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'test-view',
          documentTypeKey: 'doc-type-1',
          formData: { field1: 'val1' },
          isUpdateCard: true,
        }),
      };
      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'rendered-view',
          sections: [
            {
              header: 'Section 1',
              widgets: [
                {
                  textInput: {
                    name: 'field1',
                    onChangeAction: { action: 'onFormChange' },
                  },
                },
              ],
            },
          ],
        }),
      } as unknown as SchemaDrivenUiService;

      const wrapper = createUiProcessRequestWrapper(mockOrchestrator, mockSchemaDrivenUi);

      const context: WorkspaceExecutionContext = {
        baseUrl: 'https://my-host.internal',
        formData: { field1: 'val1' },
      };

      const result = (await wrapper(context)) as GoogleWorkspaceActionResponse;

      expect(mockOrchestrator.processUiEvent).toHaveBeenCalled();
      expect(mockSchemaDrivenUi.generateView).toHaveBeenCalledWith(
        expect.objectContaining({
          viewId: 'test-view',
          documentTypeKey: 'doc-type-1',
          formData: { field1: 'val1' },
        })
      );

      // Verify updateCard returned and baseUrl applied to action routes
      expect(result.action.navigations?.[0]?.updateCard).toBeDefined();
      expect('notification' in result.action).toBe(false);
      const updateCard = result.action.navigations![0].updateCard!;
      const widget = updateCard.sections[0].widgets[0];
      expect(widget.textInput?.onChangeAction?.function).toBe(
        'https://my-host.internal/workspace/on-form-change'
      );
    });

    it('forwards intent.notification when intent.isUpdateCard === true into paired updateCard + notification response', async () => {
      const notificationText = 'Created "Harborview Document Log" in "1 Admin".';
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'test-view',
          isUpdateCard: true,
          notification: notificationText,
        }),
      };
      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'rendered-view',
          header: { title: 'Updated View' },
          sections: [
            {
              widgets: [{ textParagraph: { text: 'Log created' } }],
            },
          ],
        }),
      } as unknown as SchemaDrivenUiService;

      const wrapper = createUiProcessRequestWrapper(mockOrchestrator, mockSchemaDrivenUi);
      const result = (await wrapper({})) as GoogleWorkspaceActionResponse;

      expect(result.action.navigations?.[0]?.updateCard?.header?.title).toBe('Updated View');
      expect(result.action.notification).toEqual({ text: notificationText });
    });

    it('omits notification when intent.isUpdateCard === true and intent.notification is undefined', async () => {
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'test-view',
          isUpdateCard: true,
          notification: undefined,
        }),
      };
      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'rendered-view',
          header: { title: 'Updated View' },
          sections: [
            {
              widgets: [{ textParagraph: { text: 'No notification' } }],
            },
          ],
        }),
      } as unknown as SchemaDrivenUiService;

      const wrapper = createUiProcessRequestWrapper(mockOrchestrator, mockSchemaDrivenUi);
      const result = (await wrapper({})) as GoogleWorkspaceActionResponse;

      expect(result.action.navigations?.[0]?.updateCard?.header?.title).toBe('Updated View');
      expect('notification' in result.action).toBe(false);
    });

    it('forwards hostApp and gmail context from WorkspaceExecutionContext to UiProcessEventContext', async () => {
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'test-view',
        }),
      };
      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'test-view',
          sections: [{ widgets: [{ textParagraph: { text: 'OK' } }] }],
        }),
      } as unknown as SchemaDrivenUiService;

      const wrapper = createUiProcessRequestWrapper(mockOrchestrator, mockSchemaDrivenUi);

      const context: WorkspaceExecutionContext = {
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-987',
          threadId: 'th-654',
          accessToken: 'ya29.token',
        },
      };

      await wrapper(context);

      expect(mockOrchestrator.processUiEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          hostApp: 'GMAIL',
          gmail: {
            messageId: 'msg-987',
            threadId: 'th-654',
            accessToken: 'ya29.token',
          },
        })
      );
    });

    it('supports asynchronous resolver functions for per-request instantiation', async () => {
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'test-view',
        }),
      };
      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'test-view',
          header: { title: 'Resolved per-request' },
          sections: [{ widgets: [{ textParagraph: { text: 'OK' } }] }],
        }),
      } as unknown as SchemaDrivenUiService;

      const orchestratorResolver = vi.fn().mockResolvedValue(mockOrchestrator);
      const schemaUiResolver = vi.fn().mockResolvedValue(mockSchemaDrivenUi);

      const wrapper = createUiProcessRequestWrapper(orchestratorResolver, schemaUiResolver);

      const context: WorkspaceExecutionContext = {
        actionName: 'customAction',
        userOAuthToken: 'token-resolver-test',
      };

      const result = (await wrapper(context)) as GoogleWorkspaceActionResponse;

      expect(orchestratorResolver).toHaveBeenCalledWith(context);
      expect(mockOrchestrator.processUiEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          actionName: 'customAction',
        })
      );
      expect(result.action.navigations?.[0]?.pushCard?.header.title).toBe(
        'Resolved per-request'
      );
    });
  });

  describe('Request-scoped wiring and concurrency token isolation', () => {
    it('isolates OAuth tokens and execution context across concurrent requests using createDocumentService', async () => {
      interface TrackedService {
        token?: string | undefined;
        targetId?: string | undefined;
        mockProcessDocument: ReturnType<typeof vi.fn>;
      }

      const trackedServices: TrackedService[] = [];

      const createDocumentService = vi.fn(async (context: WorkspaceExecutionContext) => {
        // Asynchronous delay simulating per-request client/adapter instantiation
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 20 + 5));

        const mockProcessDocument = vi.fn(async () => {
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 15 + 5));
          return {
            success: true,
            outputs: [{ id: context.selectedItems?.[0]?.id }],
          };
        });

        const service = {
          processDocument: mockProcessDocument,
        } as unknown as DocumentService;

        trackedServices.push({
          token: context.userOAuthToken,
          targetId: context.selectedItems?.[0]?.id,
          mockProcessDocument,
        });

        return service;
      });

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        createDocumentService,
      });

      const req1: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        userOAuthToken: 'token-user-alpha',
        selectedItems: [{ id: 'file-target-alpha' }],
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'communication-project',
          SelectFiles: 'file-target-alpha',
          contact: 'Alpha Contact',
          date: '260901',
        },
      };

      const req2: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        userOAuthToken: 'token-user-beta',
        selectedItems: [{ id: 'file-target-beta' }],
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'communication-project',
          SelectFiles: 'file-target-beta',
          contact: 'Beta Contact',
          date: '260902',
        },
      };

      const req3: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        userOAuthToken: 'token-user-gamma',
        selectedItems: [{ id: 'file-target-gamma' }],
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'communication-project',
          SelectFiles: 'file-target-gamma',
          contact: 'Gamma Contact',
          date: '260903',
        },
      };

      // Launch all 3 requests simultaneously
      const [res1, res2, res3] = (await Promise.all([
        wiring.requestScopedWrapper.processUiEvent(req1),
        wiring.requestScopedWrapper.processUiEvent(req2),
        wiring.requestScopedWrapper.processUiEvent(req3),
      ])) as GoogleWorkspaceActionResponse[];

      // All requests must succeed with pushed Success Cards (no notification toast)
      expect(res1.action?.notification).toBeUndefined();
      expect(res2.action?.notification).toBeUndefined();
      expect(res3.action?.notification).toBeUndefined();
      expect(res1.action?.navigations?.[0]?.pushCard?.header.title).toBe('Communication Project Filed');
      expect(res2.action?.navigations?.[0]?.pushCard?.header.title).toBe('Communication Project Filed');
      expect(res3.action?.navigations?.[0]?.pushCard?.header.title).toBe('Communication Project Filed');

      // createDocumentService factory was invoked exactly 3 times
      expect(createDocumentService).toHaveBeenCalledTimes(3);

      // Verify each factory invocation received isolated request context
      const alphaTracked = trackedServices.find((s) => s.token === 'token-user-alpha');
      const betaTracked = trackedServices.find((s) => s.token === 'token-user-beta');
      const gammaTracked = trackedServices.find((s) => s.token === 'token-user-gamma');

      expect(alphaTracked).toBeDefined();
      expect(alphaTracked?.targetId).toBe('file-target-alpha');
      expect(alphaTracked?.mockProcessDocument).toHaveBeenCalledTimes(1);
      expect(alphaTracked?.mockProcessDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          space: {
            id: 'proj-1',
            name: 'Project Alpha',
            typeId: 'projects',
            abstractStorageId: 'proj-1',
          },
          data: expect.objectContaining({ contact: 'Alpha Contact', date: '260901' }),
        }),
        'onSubmit'
      );

      expect(betaTracked).toBeDefined();
      expect(betaTracked?.targetId).toBe('file-target-beta');
      expect(betaTracked?.mockProcessDocument).toHaveBeenCalledTimes(1);
      expect(betaTracked?.mockProcessDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          space: {
            id: 'proj-1',
            name: 'Project Alpha',
            typeId: 'projects',
            abstractStorageId: 'proj-1',
          },
          data: expect.objectContaining({ contact: 'Beta Contact', date: '260902' }),
        }),
        'onSubmit'
      );

      expect(gammaTracked).toBeDefined();
      expect(gammaTracked?.targetId).toBe('file-target-gamma');
      expect(gammaTracked?.mockProcessDocument).toHaveBeenCalledTimes(1);
      expect(gammaTracked?.mockProcessDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          space: {
            id: 'proj-1',
            name: 'Project Alpha',
            typeId: 'projects',
            abstractStorageId: 'proj-1',
          },
          data: expect.objectContaining({ contact: 'Gamma Contact', date: '260903' }),
        }),
        'onSubmit'
      );
    });

    it('isolates request-scoped DocumentSpaceService instances across concurrent requests', async () => {
      const spaceCalls: Array<{ token?: string | undefined }> = [];

      const createDocumentSpaceService = vi.fn(async (context: WorkspaceExecutionContext) => {
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 15 + 5));

        return {
          getAllTypes: () => [
            {
              id: 'projects',
              displayName: 'Projects',
              spaceSchema: { allowedDocumentTypes: ['communication-project'] },
              storageConfig: {},
            },
          ],
          getCollection: vi.fn(async () => {
            spaceCalls.push({ token: context.userOAuthToken });
            return {
              type: {
                id: 'projects',
                displayName: 'Projects',
                spaceSchema: { allowedDocumentTypes: ['communication-project'] },
              },
              spaces: [{ id: `space-${context.userOAuthToken}`, name: `Space for ${context.userOAuthToken}` }],
            };
          }),
        } as unknown as DocumentSpaceService;
      });

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        createDocumentSpaceService,
        manifestProvider: mockManifestProvider,
      });

      const reqA: WorkspaceExecutionContext = {
        actionName: 'onSpaceTypeChange',
        userOAuthToken: 'token-client-A',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentType: 'communication-project',
        },
      };

      const reqB: WorkspaceExecutionContext = {
        actionName: 'onSpaceTypeChange',
        userOAuthToken: 'token-client-B',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentType: 'communication-project',
        },
      };

      const [resA, resB] = (await Promise.all([
        wiring.requestScopedWrapper.processUiEvent(reqA),
        wiring.requestScopedWrapper.processUiEvent(reqB),
      ])) as GoogleWorkspaceActionResponse[];

      expect(resA.action?.navigations?.[0]?.updateCard).toBeDefined();
      expect(resB.action?.navigations?.[0]?.updateCard).toBeDefined();

      expect(createDocumentSpaceService).toHaveBeenCalledTimes(2);
      expect(createDocumentSpaceService).toHaveBeenCalledWith(reqA);
      expect(createDocumentSpaceService).toHaveBeenCalledWith(reqB);

      expect(spaceCalls).toEqual(
        expect.arrayContaining([{ token: 'token-client-A' }, { token: 'token-client-B' }])
      );
    });

    it('throws error on startup if neither documentSpaceService nor createDocumentSpaceService is provided', () => {
      expect(() =>
        createUiProcessManagerWiring({
          configProvider: mockConfigProvider,
          manifestProvider: mockManifestProvider,
        })
      ).toThrow(/Either documentSpaceService or createDocumentSpaceService must be provided/);
    });

    const createDynamicManifestProvider = (): RawManifestProviderPort => ({
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./document-types/communication-project.json'],
        configuration: {
          workspace: {
            defaultDocumentType: 'communication-project',
            defaultDocumentSpaceType: 'projects',
          },
        },
      }),
      readParsedSchema: vi.fn().mockImplementation(async () => {
        return {
          key: 'communication-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              {
                key: 'contact',
                name: 'Contact',
                type: 'string',
                options: {
                  source: 'contactFolders',
                  key: 'name',
                  name: 'name',
                  allowUserInput: true,
                },
              },
            ],
            optionSources: {
              contactFolders: {
                provider: 'google_drive',
                method: 'list_folders',
                relativePath: '1 Admin/Communication',
              },
            },
          },
          documentUiSchema: {
            layout: ['contact'],
            fields: {
              contact: { widget: 'selectionInput', label: 'Contact' },
            },
          },
        };
      }),
    });

    it('wires dynamic options fetcher so that documents load dynamic dropdown options', async () => {
      const dynamicManifestProvider = createDynamicManifestProvider();

      const mockFetcher: OptionsFetcherPort = {
        fetchOptions: vi.fn().mockResolvedValue({
          contactFolders: [
            { text: 'Folder Alpha', value: 'Folder Alpha' },
            { text: 'Folder Beta', value: 'Folder Beta' },
          ],
        }),
      };

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: dynamicManifestProvider,
        optionsFetcher: mockFetcher,
      });

      const response = (await wiring.requestScopedWrapper.processUiEvent({
        actionName: 'onSpaceTypeChange',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace_projects: 'space-folder-xyz',
          SelectDocumentType: 'communication-project',
        },
      })) as GoogleWorkspaceActionResponse;

      expect(mockFetcher.fetchOptions).toHaveBeenCalledWith(
        [
          {
            sourceKey: 'contactFolders',
            optionSource: {
              provider: 'google_drive',
              method: 'list_folders',
              relativePath: '1 Admin/Communication',
            },
          },
        ],
        expect.objectContaining({
          spaceId: 'space-folder-xyz',
          documentTypeKey: 'communication-project',
        })
      );

      const updateCard = response.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();
      const docInfoSection = updateCard!.sections.find((s) => s.header === 'Document Data');
      expect(docInfoSection).toBeDefined();
      const contactWidget = docInfoSection!.widgets.find(
        (w) => w.selectionInput?.name === 'contact_communication-project'
      );
      expect(contactWidget).toBeDefined();
      expect(contactWidget!.selectionInput?.items).toEqual([
        { text: 'Folder Alpha', value: 'Folder Alpha' },
        { text: 'Folder Beta', value: 'Folder Beta' },
      ]);
    });

    it('fetches dynamic options for contact field and retains space input value when onFormChange is triggered by document space change', async () => {
      const mockFetcher = {
        fetchOptions: vi.fn().mockResolvedValue({
          contactFolders: [
            { text: 'Client ACME', value: 'Client ACME' },
          ],
        }),
      };

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: createDynamicManifestProvider(),
        optionsFetcher: mockFetcher,
      });

      const response = (await wiring.requestScopedWrapper.processUiEvent({
        actionName: 'onFormChange',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace_projects: 'new-space-folder-id',
          SelectDocumentType_projects: 'communication-project',
        },
      })) as GoogleWorkspaceActionResponse;

      expect(mockFetcher.fetchOptions).toHaveBeenCalledWith(
        [
          {
            sourceKey: 'contactFolders',
            optionSource: {
              provider: 'google_drive',
              method: 'list_folders',
              relativePath: '1 Admin/Communication',
            },
          },
        ],
        expect.objectContaining({
          spaceId: 'new-space-folder-id',
          documentTypeKey: 'communication-project',
        })
      );

      const updateCard = response.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();

      // Document Type Selection section: Document Space widget retains value and has onChangeAction
      const docTypeSection = updateCard!.sections.find((s) => s.header === 'Document Type');
      expect(docTypeSection).toBeDefined();
      const spaceWidget = docTypeSection!.widgets.find(
        (w) => w.textInput?.name === 'SelectDocumentSpace_projects'
      );
      expect(spaceWidget).toBeDefined();
      expect(spaceWidget!.textInput?.value).toBe('new-space-folder-id');
      expect(spaceWidget!.textInput?.onChangeAction?.function).toMatch(/\/workspace\/on-form-change$/);

      // Document Data section: Contact widget receives updated options
      const docInfoSection = updateCard!.sections.find((s) => s.header === 'Document Data');
      expect(docInfoSection).toBeDefined();
      const contactWidget = docInfoSection!.widgets.find(
        (w) => w.selectionInput?.name === 'contact_communication-project'
      );
      expect(contactWidget).toBeDefined();
      expect(contactWidget!.selectionInput?.items).toEqual([
        { text: 'Client ACME', value: 'Client ACME' },
      ]);
    });

    it('clears spaceId and does not pass stale spaceId to dynamic options fetcher when user clears space input on onFormChange', async () => {
      const mockFetcher: OptionsFetcherPort = {
        fetchOptions: vi.fn().mockResolvedValue({
          contactFolders: [],
        }),
      };

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: createDynamicManifestProvider(),
        optionsFetcher: mockFetcher,
      });

      const response = (await wiring.requestScopedWrapper.processUiEvent({
        actionName: 'onFormChange',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace_projects: '',
          SelectDocumentType_projects: 'communication-project',
          spaceId: 'stale-space-folder-id',
        },
      })) as GoogleWorkspaceActionResponse;

      expect(mockFetcher.fetchOptions).toHaveBeenCalledWith(
        expect.any(Array),
        expect.not.objectContaining({
          spaceId: 'stale-space-folder-id',
        })
      );
      const callContext = (mockFetcher.fetchOptions as ReturnType<typeof vi.fn>).mock.calls[0][1];
      expect(callContext.spaceId).toBeUndefined();
      expect(callContext.formData?.spaceId).toBeUndefined();

      const updateCard = response.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();

      const docInfoSection = updateCard!.sections.find((s) => s.header === 'Document Data');
      expect(docInfoSection).toBeDefined();
      const contactWidget = docInfoSection!.widgets.find(
        (w) => w.selectionInput?.name === 'contact_communication-project'
      );
      expect(contactWidget).toBeDefined();
      expect(contactWidget!.selectionInput?.items).toEqual([
        { text: 'No options found', value: '' },
      ]);
    });
  });

  describe('createUiProcessRequestWrapper file selection forwarding', () => {
    it('forwards intent.selectionState.files to schemaDrivenUiService.generateView', async () => {
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'drive-document-process-card',
          documentTypeKey: 'communication-project',
          selectionState: {
            spaces: ['Project Alpha'],
            spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
            documentTypes: [{ text: 'Comm Project', value: 'comm-project', selected: true }],
            files: [{ text: 'Proposal.pdf', value: 'file-123', selected: true }],
          },
          formData: {},
          isUpdateCard: false,
        }),
      };

      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'drive-document-process-card',
          header: { title: 'Test', subtitle: 'Test' },
          sections: [{ header: 'Test', widgets: [{ textParagraph: { text: 'test' } }] }],
        }),
      };

      const wrapper = createUiProcessRequestWrapper(
        mockOrchestrator as unknown as UiProcessOrchestratorPort,
        mockSchemaDrivenUi as unknown as SchemaDrivenUiService
      );

      await wrapper.processUiEvent({
        baseUrl: 'http://localhost:3000',
        selectedItems: [{ id: 'file-123', title: 'Proposal.pdf' }],
      });

      expect(mockSchemaDrivenUi.generateView).toHaveBeenCalledWith(
        expect.objectContaining({
          selectionState: expect.objectContaining({
            files: [{ text: 'Proposal.pdf', value: 'file-123', selected: true }],
          }),
        })
      );
    });

    it('preserves mimeType when mapping selectedItems into UiProcessEventContext', async () => {
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'drive-document-process-card',
          documentTypeKey: 'communication-project',
          selectionState: {
            spaces: ['Project Alpha'],
            spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
            documentTypes: [{ text: 'Comm Project', value: 'comm-project', selected: true }],
          },
          formData: {},
          isUpdateCard: false,
        }),
      };

      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'drive-document-process-card',
          header: { title: 'Test', subtitle: 'Test' },
          sections: [{ header: 'Test', widgets: [{ textParagraph: { text: 'test' } }] }],
        }),
      };

      const wrapper = createUiProcessRequestWrapper(
        mockOrchestrator as unknown as UiProcessOrchestratorPort,
        mockSchemaDrivenUi as unknown as SchemaDrivenUiService
      );

      await wrapper.processUiEvent({
        baseUrl: 'http://localhost:3000',
        selectedItems: [
          { id: 'file-123', title: 'Doc.pdf', mimeType: 'application/pdf' },
        ],
      });

      expect(mockOrchestrator.processUiEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          selectedItems: [
            { id: 'file-123', title: 'Doc.pdf', mimeType: 'application/pdf' },
          ],
        })
      );
    });
  });

  describe('Lazy DocumentService instantiation on processDocument', () => {
    it('does not eagerly instantiate createDocumentService on initial render or non-submission actions', async () => {
      const createDocumentService = vi.fn();

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        createDocumentService,
      });

      await wiring.requestScopedWrapper.processUiEvent({
        selectedItems: [{ id: 'file-123', title: 'File.pdf' }],
      });

      expect(createDocumentService).not.toHaveBeenCalled();
    });

    it('lazily instantiates createDocumentService on processDocument with selectedItems overridden by sourceFiles and passes clean payload per ADR-0005', async () => {
      let passedContext: WorkspaceExecutionContext | undefined;
      const mockProcessDocument = vi.fn().mockResolvedValue({ success: true });

      const createDocumentService = vi.fn(async (ctx: WorkspaceExecutionContext) => {
        passedContext = ctx;
        return {
          processDocument: mockProcessDocument,
        } as unknown as DocumentService;
      });

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        createDocumentService,
      });

      const req: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        userOAuthToken: 'token-user-123',
        selectedItems: [
          { id: 'file-1', title: 'First.pdf', mimeType: 'application/pdf' },
          { id: 'file-2', title: 'Second.png', mimeType: 'image/png' },
        ],
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'communication-project',
          SelectFiles: 'file-2', // only file-2 is checked
          contact: 'Test Contact',
          date: '260901',
        },
      };

      const result = (await wiring.requestScopedWrapper.processUiEvent(req)) as GoogleWorkspaceActionResponse;

      expect(result.action?.notification).toBeUndefined();
      expect(result.action?.navigations?.[0]?.pushCard?.header.title).toBe('Communication Project Filed');
      expect(createDocumentService).toHaveBeenCalledTimes(1);

      // Verify activeContext.selectedItems has only the checked file (file-2) and preserved mimeType
      expect(passedContext?.selectedItems).toEqual([
        { id: 'file-2', title: 'Second.png', mimeType: 'image/png' },
      ]);
      expect(passedContext?.userOAuthToken).toBe('token-user-123');

      // Verify activeDocService.processDocument receives forwarded sourceFiles on DocumentModel
      // while ephemeral fields (targetMessageId, selectedLogId) remain stripped per ADR-0005/ADR-0020
      expect(mockProcessDocument).toHaveBeenCalledWith(
        {
          type: 'communication-project',
          data: {
            contact: 'Test Contact',
            date: '260901',
          },
          space: {
            id: 'proj-1',
            name: 'Project Alpha',
            typeId: 'projects',
            abstractStorageId: 'proj-1',
          },
          sourceFiles: [
            {
              id: 'file-2',
              name: 'Second.png',
              mimeType: 'image/png',
              origin: 'drive',
            },
          ],
        },
        'onSubmit'
      );
      const calledPayload = mockProcessDocument.mock.calls[0][0];
      expect(calledPayload).not.toHaveProperty('targetMessageId');
      expect(calledPayload).not.toHaveProperty('selectedLogId');
    });

    it('instantiates DocumentService exactly once per request and dispatches processDocument', async () => {
      let passedContext: WorkspaceExecutionContext | undefined;
      const mockProcessDocument = vi.fn().mockResolvedValue({ success: true });
      const createDocumentService = vi.fn(async (ctx: WorkspaceExecutionContext) => {
        passedContext = ctx;
        return {
          processDocument: mockProcessDocument,
        } as unknown as DocumentService;
      });

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        createDocumentService,
      });

      const req: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-valid-test',
        },
        selectedItems: [
          { id: 'att-1', title: 'Invoice.pdf', mimeType: 'application/pdf' },
        ],
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'communication-project',
          SelectFiles: ['att-1'],
          contact: 'Acme Corp',
        },
      };

      const result = (await wiring.requestScopedWrapper.processUiEvent(req)) as GoogleWorkspaceActionResponse;

      expect(result.action?.notification).toBeUndefined();
      expect(result.action?.navigations?.[0]?.pushCard?.header.title).toBe('Communication Project Filed');
      expect(createDocumentService).toHaveBeenCalledTimes(1);
      expect(mockProcessDocument).toHaveBeenCalledTimes(1);
      expect(passedContext?.sourceFiles).toEqual([
        {
          id: 'att-1',
          name: 'Invoice.pdf',
          mimeType: 'application/pdf',
          origin: 'gmail-attachment',
        },
      ]);
    });

    it('propagates targetMessageId from runner payload to activeContext.gmail.messageId when instantiating DocumentService on processDocument', async () => {
      let passedContext: WorkspaceExecutionContext | undefined;
      const mockProcessDocument = vi.fn().mockResolvedValue({ success: true });
      const createDocumentService = vi.fn(async (ctx: WorkspaceExecutionContext) => {
        passedContext = ctx;
        return {
          processDocument: mockProcessDocument,
        } as unknown as DocumentService;
      });

      const mockGmailPort: UiProcessGmailPort = {
        getMessageAttachments: vi.fn(),
        getThreadMessages: vi.fn().mockResolvedValue([
          {
            id: 'msg-thread-1',
            attachments: [{ id: 'att-1', title: 'Doc1.pdf', mimeType: 'application/pdf' }],
          },
          {
            id: 'msg-thread-2',
            attachments: [{ id: 'att-2', title: 'Doc2.pdf', mimeType: 'application/pdf' }],
          },
        ]),
        getMessageDetails: vi.fn(),
      };

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        createDocumentService,
        gmailPort: mockGmailPort,
      });

      const req: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-thread-1',
          threadId: 'th-thread-123',
          accessToken: 'tok-gmail-test',
        },
        formData: {
          SelectEmailMessage: 'msg-thread-2',
          SelectFiles: ['att-2'],
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'communication-project',
          contact: 'Acme Corp',
        },
      };

      const result = (await wiring.requestScopedWrapper.processUiEvent(req)) as GoogleWorkspaceActionResponse;

      expect(result.action?.notification).toBeUndefined();
      expect(result.action?.navigations?.[0]?.pushCard?.header.title).toBe('Communication Project Filed');
      expect(createDocumentService).toHaveBeenCalledTimes(1);
      expect(passedContext?.gmail?.messageId).toBe('msg-thread-2');
      expect(passedContext?.gmail?.threadId).toBe('th-thread-123');
      expect(passedContext?.gmail?.accessToken).toBe('tok-gmail-test');
    });

    it('bypasses cached Gmail thread via CacheSession.bypassRead on refresh without passing skipCache to gmailClient', async () => {
      const mockGetThread = vi.fn().mockResolvedValue({
        id: 'th-skip-wiring',
        messages: [
          {
            id: 'msg-w-1',
            from: 'Alice <alice@example.com>',
            date: 'Mon, 19 Oct 2026 10:00:00 +0000',
            attachments: [{ id: 'att-w-1', filename: 'W1.pdf', mimeType: 'application/pdf', size: 100 }],
          },
        ],
      });
      const mockGetMessage = vi.fn().mockResolvedValue({
        id: 'msg-w-1',
        from: 'Alice <alice@example.com>',
        date: 'Mon, 19 Oct 2026 10:00:00 +0000',
        attachments: [{ id: 'att-w-1', filename: 'W1.pdf', mimeType: 'application/pdf', size: 100 }],
      });

      const mockGmailClient = {
        getThread: mockGetThread,
        getMessage: mockGetMessage,
      } as unknown as GoogleGmailClient;

      const store = new CacheStore();

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        gmailClient: mockGmailClient,
        getCacheSession: (ctx) =>
          new CacheSession({
            store,
            principalKey: 'user:alice',
            bypassRead: ctx.actionName === 'refresh' || ctx.actionName === 'startOver',
          }),
      });

      const baseReq: WorkspaceExecutionContext = {
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-w-1',
          threadId: 'th-skip-wiring',
          accessToken: 'tok-refresh-wiring',
        },
      };

      await wiring.requestScopedWrapper.processUiEvent(baseReq);
      await wiring.requestScopedWrapper.processUiEvent(baseReq);
      expect(mockGetThread).toHaveBeenCalledTimes(1);

      await wiring.requestScopedWrapper.processUiEvent({
        ...baseReq,
        actionName: 'refresh',
      });
      expect(mockGetThread).toHaveBeenCalledTimes(2);
      expect(mockGetThread).toHaveBeenLastCalledWith('th-skip-wiring', {
        auth: 'tok-refresh-wiring',
        resolveLabelMap: expect.any(Function),
      });
    });

    it('wraps injected gmailPort with CachingUiProcessGmailAdapter when getCacheSession is set even without token', async () => {
      const mockGetThreadMessages = vi.fn().mockResolvedValue([
        {
          id: 'msg-inj-1',
          from: 'Alice <alice@example.com>',
          date: 'Mon, 19 Oct 2026 10:00:00 +0000',
          attachments: [{ id: 'att-inj-1', title: 'Inj.pdf', mimeType: 'application/pdf' }],
        },
      ]);
      const injectedGmailPort: UiProcessGmailPort = {
        getMessageAttachments: vi.fn(),
        getThreadMessages: mockGetThreadMessages,
      };

      const store = new CacheStore();

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        gmailPort: injectedGmailPort,
        getCacheSession: () => new CacheSession({ store, principalKey: 'user:alice' }),
      });

      const reqWithoutToken: WorkspaceExecutionContext = {
        hostApp: 'GMAIL',
        gmail: {
          messageId: 'msg-inj-1',
          threadId: 'th-inj-1',
        },
      };

      await wiring.requestScopedWrapper.processUiEvent(reqWithoutToken);
      await wiring.requestScopedWrapper.processUiEvent(reqWithoutToken);
      expect(mockGetThreadMessages).toHaveBeenCalledTimes(1);
    });

    it('passes through enriched message metadata (threadId, subject, to, cc, plainTextBody, htmlBody) in createGmailPortForToken (Ticket #292)', async () => {
      const mockGetThread = vi.fn().mockResolvedValue({
        id: 'th-enriched-test',
        messages: [
          {
            id: 'msg-enriched-1',
            threadId: 'th-enriched-test',
            subject: 'Submittal 071200-001 Waterproofing Review',
            from: 'Alice <alice@example.com>',
            to: 'Bob <bob@example.com>',
            cc: 'Carol <carol@example.com>',
            date: 'Mon, 19 Oct 2026 10:00:00 +0000',
            plainTextBody: 'Please find submittal attached.',
            htmlBody: '<p>Please find submittal attached.</p>',
            attachments: [{ partId: 'part-1', attachmentId: 'att-1', filename: 'Submittal.pdf', mimeType: 'application/pdf', size: 100 }],
          },
        ],
      });
      const mockGetMessage = vi.fn().mockResolvedValue({
        id: 'msg-enriched-1',
        threadId: 'th-enriched-test',
        subject: 'Submittal 071200-001 Waterproofing Review',
        from: 'Alice <alice@example.com>',
        to: 'Bob <bob@example.com>',
        cc: 'Carol <carol@example.com>',
        date: 'Mon, 19 Oct 2026 10:00:00 +0000',
        plainTextBody: 'Please find submittal attached.',
        htmlBody: '<p>Please find submittal attached.</p>',
        attachments: [{ partId: 'part-1', attachmentId: 'att-1', filename: 'Submittal.pdf', mimeType: 'application/pdf', size: 100 }],
      });

      const mockGmailClient = {
        getThread: mockGetThread,
        getMessage: mockGetMessage,
      } as unknown as GoogleGmailClient;

      const port = createGmailPortForToken(mockGmailClient, 'tok-enriched-test');
      expect(typeof port.getThreadMessages).toBe('function');
      const threadMsgs = await port.getThreadMessages!('th-enriched-test');
      expect(threadMsgs).toHaveLength(1);
      expect(threadMsgs[0]).toEqual({
        id: 'msg-enriched-1',
        threadId: 'th-enriched-test',
        subject: 'Submittal 071200-001 Waterproofing Review',
        from: 'Alice <alice@example.com>',
        to: 'Bob <bob@example.com>',
        cc: 'Carol <carol@example.com>',
        date: 'Mon, 19 Oct 2026 10:00:00 +0000',
        plainTextBody: 'Please find submittal attached.',
        htmlBody: '<p>Please find submittal attached.</p>',
        attachments: [
          {
            id: 'part-1',
            partId: 'part-1',
            attachmentId: 'att-1',
            title: 'Submittal.pdf',
            mimeType: 'application/pdf',
          },
        ],
      });

      const singleMsg = await port.getMessageDetails!('msg-enriched-1');
      expect(singleMsg).toEqual({
        id: 'msg-enriched-1',
        threadId: 'th-enriched-test',
        subject: 'Submittal 071200-001 Waterproofing Review',
        from: 'Alice <alice@example.com>',
        to: 'Bob <bob@example.com>',
        cc: 'Carol <carol@example.com>',
        date: 'Mon, 19 Oct 2026 10:00:00 +0000',
        plainTextBody: 'Please find submittal attached.',
        htmlBody: '<p>Please find submittal attached.</p>',
        attachments: [
          {
            id: 'part-1',
            partId: 'part-1',
            attachmentId: 'att-1',
            title: 'Submittal.pdf',
            mimeType: 'application/pdf',
          },
        ],
      });
    });
  });

  describe('mapUiViewToWorkspaceUiView rich primitives (#347)', () => {
    it('forwards textParagraph.maxLines cleanly into WorkspaceUiView and translateUiViewToWorkspaceCard', () => {
      const uiView: UiView = {
        id: 'rich-view',
        sections: [
          {
            widgets: [
              {
                textParagraph: {
                  text: 'Truncated summary',
                  maxLines: 3,
                },
              },
            ],
          },
        ],
      };

      const workspaceUiView = mapUiViewToWorkspaceUiView(uiView);
      expect(workspaceUiView.sections[0].widgets[0]).toEqual({
        textParagraph: {
          text: 'Truncated summary',
          maxLines: 3,
        },
      });

      const card = translateUiViewToWorkspaceCard(workspaceUiView);
      expect(card.sections[0].widgets[0]).toEqual({
        textParagraph: {
          text: 'Truncated summary',
          maxLines: 3,
        },
      });
    });

    it('omits maxLines key from WorkspaceUiView when textParagraph.maxLines is undefined', () => {
      const uiView: UiView = {
        id: 'rich-view-undefined-max-lines',
        sections: [
          {
            widgets: [
              {
                textParagraph: {
                  text: 'Full summary',
                  maxLines: undefined,
                },
              },
            ],
          },
        ],
      };

      const workspaceUiView = mapUiViewToWorkspaceUiView(uiView);
      const widget = workspaceUiView.sections[0].widgets[0];
      expect(widget).toEqual({
        textParagraph: {
          text: 'Full summary',
        },
      });
      expect('textParagraph' in widget && 'maxLines' in widget.textParagraph).toBe(false);
    });

    it('forwards button color (with alpha: 0 and omitted alpha) and disabled (true/false) into WorkspaceUiView and translateUiViewToWorkspaceCard', () => {
      const uiView: UiView = {
        id: 'rich-buttons-view',
        sections: [
          {
            widgets: [
              {
                buttonList: {
                  buttons: [
                    {
                      text: 'Alpha Zero Disabled',
                      color: { red: 0.1, green: 0.45, blue: 0.91, alpha: 0 },
                      disabled: true,
                    },
                    {
                      text: 'Omitted Alpha Enabled',
                      color: { red: 0.2, green: 0.3, blue: 0.4 },
                      disabled: false,
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      const workspaceUiView = mapUiViewToWorkspaceUiView(uiView);
      expect(workspaceUiView.sections[0].widgets[0]).toEqual({
        buttonList: {
          buttons: [
            {
              text: 'Alpha Zero Disabled',
              color: { red: 0.1, green: 0.45, blue: 0.91, alpha: 0 },
              disabled: true,
            },
            {
              text: 'Omitted Alpha Enabled',
              color: { red: 0.2, green: 0.3, blue: 0.4 },
              disabled: false,
            },
          ],
        },
      });

      const card = translateUiViewToWorkspaceCard(workspaceUiView);
      expect(card.sections[0].widgets[0]).toEqual({
        buttonList: {
          buttons: [
            {
              text: 'Alpha Zero Disabled',
              color: { red: 0.1, green: 0.45, blue: 0.91, alpha: 0 },
              disabled: true,
            },
            {
              text: 'Omitted Alpha Enabled',
              color: { red: 0.2, green: 0.3, blue: 0.4 },
              disabled: false,
            },
          ],
        },
      });
    });

    it('omits alpha, color, and disabled keys from WorkspaceUiView buttons when undefined', () => {
      const uiView: UiView = {
        id: 'rich-buttons-undefined-view',
        sections: [
          {
            widgets: [
              {
                buttonList: {
                  buttons: [
                    {
                      text: 'Alpha Undefined',
                      color: { red: 0.1, green: 0.2, blue: 0.3, alpha: undefined },
                      disabled: undefined,
                    },
                    {
                      text: 'Color Undefined',
                      color: undefined,
                      disabled: undefined,
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      const workspaceUiView = mapUiViewToWorkspaceUiView(uiView);
      const widget = workspaceUiView.sections[0].widgets[0];
      expect('buttonList' in widget).toBe(true);
      if (!('buttonList' in widget)) return;
      const buttons = widget.buttonList.buttons as Array<Record<string, unknown>>;

      expect(buttons[0]).toEqual({
        text: 'Alpha Undefined',
        color: { red: 0.1, green: 0.2, blue: 0.3 },
      });
      expect('alpha' in (buttons[0].color as Record<string, unknown>)).toBe(false);
      expect('disabled' in buttons[0]).toBe(false);

      expect(buttons[1]).toEqual({
        text: 'Color Undefined',
      });
      expect('color' in buttons[1]).toBe(false);
      expect('disabled' in buttons[1]).toBe(false);
    });

    it('maps server action with baseUrl while keeping openLink.url unrouted through mapUiViewToWorkspaceUiView and translateUiViewToWorkspaceCard', () => {
      const uiView: UiView = {
        id: 'rich-onclick-view',
        sections: [
          {
            widgets: [
              {
                buttonList: {
                  buttons: [
                    {
                      text: 'Copy Log',
                      onClick: { action: 'copyDocumentLog' },
                    },
                    {
                      text: 'Open Link',
                      onClick: {
                        openLink: {
                          url: '/relative/never-routed',
                          openAs: 'FULL_SIZE',
                          onClose: 'NOTHING',
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      const workspaceUiView = mapUiViewToWorkspaceUiView(uiView, 'https://addon.example.com');
      expect(workspaceUiView.sections[0].widgets[0]).toEqual({
        buttonList: {
          buttons: [
            {
              text: 'Copy Log',
              onClick: {
                action: 'copyDocumentLog',
                route: 'https://addon.example.com/workspace/action',
              },
            },
            {
              text: 'Open Link',
              onClick: {
                openLink: {
                  url: '/relative/never-routed',
                  openAs: 'FULL_SIZE',
                  onClose: 'NOTHING',
                },
              },
            },
          ],
        },
      });

      const card = translateUiViewToWorkspaceCard(workspaceUiView);
      expect(card.sections[0].widgets[0]).toEqual({
        buttonList: {
          buttons: [
            {
              text: 'Copy Log',
              onClick: {
                action: {
                  function: 'https://addon.example.com/workspace/action',
                  parameters: [{ key: 'action', value: 'copyDocumentLog' }],
                  loadIndicator: 'SPINNER',
                },
              },
            },
            {
              text: 'Open Link',
              onClick: {
                openLink: {
                  url: '/relative/never-routed',
                  openAs: 'FULL_SIZE',
                  onClose: 'NOTHING',
                },
              },
            },
          ],
        },
      });
    });

    it('omits openAs and onClose keys from WorkspaceUiView button openLink when undefined', () => {
      const uiView: UiView = {
        id: 'rich-openlink-undefined-view',
        sections: [
          {
            widgets: [
              {
                buttonList: {
                  buttons: [
                    {
                      text: 'Open Minimal',
                      onClick: {
                        openLink: {
                          url: 'https://example.com',
                          openAs: undefined,
                          onClose: undefined,
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      const workspaceUiView = mapUiViewToWorkspaceUiView(uiView, 'https://addon.example.com');
      const widget = workspaceUiView.sections[0].widgets[0];
      expect('buttonList' in widget).toBe(true);
      if (!('buttonList' in widget)) return;
      const onClick = widget.buttonList.buttons[0].onClick as {
        openLink: Record<string, unknown>;
      };

      expect(onClick).toEqual({
        openLink: {
          url: 'https://example.com',
        },
      });
      expect('openAs' in onClick.openLink).toBe(false);
      expect('onClose' in onClick.openLink).toBe(false);
    });

    it('maps decoratedText server actions with baseUrl while keeping openLink.url unrouted in both decoratedText.onClick and decoratedText.button.onClick', () => {
      const uiView: UiView = {
        id: 'rich-decorated-text-view',
        sections: [
          {
            widgets: [
              {
                decoratedText: {
                  topLabel: 'Submittal',
                  text: '071200-001 Waterproofing',
                  wrapText: true,
                  bottomLabel: '2026-11-24',
                  button: {
                    text: 'Open Log',
                    color: { red: 0.1, green: 0.45, blue: 0.91, alpha: 0.8 },
                    disabled: false,
                    onClick: {
                      openLink: {
                        url: '/log/123',
                        openAs: 'FULL_SIZE',
                        onClose: 'NOTHING',
                      },
                    },
                  },
                  onClick: {
                    action: 'selectHistoryRow',
                    parameters: { row: 4 },
                  },
                },
              },
              {
                decoratedText: {
                  text: 'Inverse Row',
                  button: {
                    text: 'Sync Row',
                    disabled: true,
                    onClick: {
                      action: 'syncHistoryRow',
                      parameters: { row: 5 },
                    },
                  },
                  onClick: {
                    openLink: {
                      url: '/relative/row-5',
                      openAs: 'OVERLAY',
                      onClose: 'RELOAD',
                    },
                  },
                },
              },
            ],
          },
        ],
      };

      const workspaceUiView = mapUiViewToWorkspaceUiView(uiView, 'https://addon.example.com');
      expect(workspaceUiView.sections[0].widgets[0]).toEqual({
        decoratedText: {
          topLabel: 'Submittal',
          text: '071200-001 Waterproofing',
          wrapText: true,
          bottomLabel: '2026-11-24',
          button: {
            text: 'Open Log',
            color: { red: 0.1, green: 0.45, blue: 0.91, alpha: 0.8 },
            disabled: false,
            onClick: {
              openLink: {
                url: '/log/123',
                openAs: 'FULL_SIZE',
                onClose: 'NOTHING',
              },
            },
          },
          onClick: {
            action: 'selectHistoryRow',
            route: 'https://addon.example.com/workspace/action',
            parameters: { row: '4' },
          },
        },
      });
      expect(workspaceUiView.sections[0].widgets[1]).toEqual({
        decoratedText: {
          text: 'Inverse Row',
          button: {
            text: 'Sync Row',
            disabled: true,
            onClick: {
              action: 'syncHistoryRow',
              route: 'https://addon.example.com/workspace/action',
              parameters: { row: '5' },
            },
          },
          onClick: {
            openLink: {
              url: '/relative/row-5',
              openAs: 'OVERLAY',
              onClose: 'RELOAD',
            },
          },
        },
      });

      const card = translateUiViewToWorkspaceCard(workspaceUiView);
      expect(card.sections[0].widgets[0]).toEqual({
        decoratedText: {
          topLabel: 'Submittal',
          text: '071200-001 Waterproofing',
          wrapText: true,
          bottomLabel: '2026-11-24',
          button: {
            text: 'Open Log',
            color: { red: 0.1, green: 0.45, blue: 0.91, alpha: 0.8 },
            disabled: false,
            onClick: {
              openLink: {
                url: '/log/123',
                openAs: 'FULL_SIZE',
                onClose: 'NOTHING',
              },
            },
          },
          onClick: {
            action: {
              function: 'https://addon.example.com/workspace/action',
              parameters: [
                { key: 'action', value: 'selectHistoryRow' },
                { key: 'row', value: '4' },
              ],
              loadIndicator: 'SPINNER',
            },
          },
        },
      });
      expect(card.sections[0].widgets[1]).toEqual({
        decoratedText: {
          text: 'Inverse Row',
          button: {
            text: 'Sync Row',
            disabled: true,
            onClick: {
              action: {
                function: 'https://addon.example.com/workspace/action',
                parameters: [
                  { key: 'action', value: 'syncHistoryRow' },
                  { key: 'row', value: '5' },
                ],
                loadIndicator: 'SPINNER',
              },
            },
          },
          onClick: {
            openLink: {
              url: '/relative/row-5',
              openAs: 'OVERLAY',
              onClose: 'RELOAD',
            },
          },
        },
      });
    });

    it('omits all undefined optional properties from WorkspaceUiView decoratedText', () => {
      const uiView: UiView = {
        id: 'rich-decorated-text-undefined-view',
        sections: [
          {
            widgets: [
              {
                decoratedText: {
                  text: 'Minimal Row',
                  topLabel: undefined,
                  wrapText: undefined,
                  bottomLabel: undefined,
                  button: undefined,
                  onClick: undefined,
                },
              },
              {
                decoratedText: {
                  text: 'Row With Button',
                  button: {
                    text: 'Open',
                    color: { red: 0.1, green: 0.2, blue: 0.3, alpha: undefined },
                    disabled: undefined,
                    onClick: {
                      openLink: {
                        url: 'https://example.com',
                        openAs: undefined,
                        onClose: undefined,
                      },
                    },
                  },
                },
              },
            ],
          },
        ],
      };

      const workspaceUiView = mapUiViewToWorkspaceUiView(uiView, 'https://addon.example.com');
      const firstWidget = workspaceUiView.sections[0].widgets[0] as unknown as {
        decoratedText?: Record<string, unknown>;
      };
      expect(firstWidget.decoratedText).toEqual({
        text: 'Minimal Row',
      });
      expect('topLabel' in firstWidget.decoratedText!).toBe(false);
      expect('wrapText' in firstWidget.decoratedText!).toBe(false);
      expect('bottomLabel' in firstWidget.decoratedText!).toBe(false);
      expect('button' in firstWidget.decoratedText!).toBe(false);
      expect('onClick' in firstWidget.decoratedText!).toBe(false);

      const secondWidget = workspaceUiView.sections[0].widgets[1] as unknown as {
        decoratedText?: { button?: Record<string, unknown> };
      };
      const mappedButton = secondWidget.decoratedText?.button;
      expect(mappedButton).toEqual({
        text: 'Open',
        color: { red: 0.1, green: 0.2, blue: 0.3 },
        onClick: {
          openLink: {
            url: 'https://example.com',
          },
        },
      });
      expect('alpha' in (mappedButton!.color as Record<string, unknown>)).toBe(false);
      expect('disabled' in mappedButton!).toBe(false);
      expect(
        'openAs' in ((mappedButton!.onClick as { openLink: Record<string, unknown> }).openLink)
      ).toBe(false);
      expect(
        'onClose' in ((mappedButton!.onClick as { openLink: Record<string, unknown> }).openLink)
      ).toBe(false);
    });
  });

  describe('selectedLogId exclusive injection seam in reqDocumentRunner (ADR 0020)', () => {
    it('assigns WorkspaceExecutionContext.selectedLogId exclusively from pre-flight resolved selectedLogId and overwrites untrusted context values', async () => {
      const mockSpaceService = {
        getAllTypes: () => [
          {
            id: 'projects',
            displayName: 'Projects',
            spaceSchema: {
              allowedDocumentTypes: ['communication-project'],
              defaultDocumentType: 'communication-project',
            },
            storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
          },
        ],
        getCollection: vi.fn().mockResolvedValue({
          spaces: [
            {
              id: 'proj-1',
              typeId: 'projects',
              name: 'Project Main',
              abstractStorageId: 'drive-proj-1',
            },
          ],
        }),
      } as unknown as DocumentSpaceService;

      const capturedContexts: WorkspaceExecutionContext[] = [];
      const mockDocService = {
        processDocument: vi.fn().mockResolvedValue({ success: true }),
      } as unknown as DocumentService;

      const documentLogPort: UiProcessDocumentLogPort = {
        requiresDocumentLog: vi.fn().mockResolvedValue(true),
        resolveLog: vi.fn().mockResolvedValue({
          status: 'resolved',
          candidate: { id: 'validated-log-id', name: 'Project Main Document Log' },
        }),
        copyLog: vi.fn(),
      };

      const wiring = createUiProcessManagerWiring({
        manifestProvider: mockManifestProvider,
        createDocumentSpaceService: () => mockSpaceService,
        createDocumentService: (ctx) => {
          capturedContexts.push(ctx);
          return mockDocService;
        },
        createDocumentLogPort: () => documentLogPort,
      });

      const response = await wiring.requestScopedWrapper.processUiEvent({
        selectedLogId: 'spoofed-incoming-id',
        actionName: 'processDocument',
        selectedItems: [{ id: 'file-1', title: 'Submittal.pdf' }],
        formData: {
          SelectDocumentSpaceType: 'projects',
          [getDocumentSpaceWidgetName('projects')]: 'Project Main',
          [getDocumentTypeWidgetName('projects')]: 'communication-project',
          SelectFiles: ['file-1'],
        },
      });

      const typedResponse = response as GoogleWorkspaceActionResponse;
      expect(typedResponse.action?.notification).toBeUndefined();
      expect(typedResponse.action?.navigations?.[0]?.pushCard?.header.title).toBe(
        'Communication Project Filed'
      );
      expect(capturedContexts).toHaveLength(1);
      expect(capturedContexts[0].selectedLogId).toBe('validated-log-id');
    });

    it('clears untrusted incoming context.selectedLogId when document type does not require DocumentLog', async () => {
      const mockSpaceService = {
        getAllTypes: () => [
          {
            id: 'projects',
            displayName: 'Projects',
            spaceSchema: {
              allowedDocumentTypes: ['communication-project'],
              defaultDocumentType: 'communication-project',
            },
            storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
          },
        ],
        getCollection: vi.fn().mockResolvedValue({
          spaces: [
            {
              id: 'proj-1',
              typeId: 'projects',
              name: 'Project Main',
              abstractStorageId: 'drive-proj-1',
            },
          ],
        }),
      } as unknown as DocumentSpaceService;

      const capturedContexts: WorkspaceExecutionContext[] = [];
      const mockDocService = {
        processDocument: vi.fn().mockResolvedValue({ success: true }),
      } as unknown as DocumentService;

      const documentLogPort: UiProcessDocumentLogPort = {
        requiresDocumentLog: vi.fn().mockResolvedValue(false),
        resolveLog: vi.fn(),
        copyLog: vi.fn(),
      };

      const wiring = createUiProcessManagerWiring({
        manifestProvider: mockManifestProvider,
        createDocumentSpaceService: () => mockSpaceService,
        createDocumentService: (ctx) => {
          capturedContexts.push(ctx);
          return mockDocService;
        },
        createDocumentLogPort: () => documentLogPort,
      });

      await wiring.requestScopedWrapper.processUiEvent({
        selectedLogId: 'spoofed-incoming-id',
        actionName: 'processDocument',
        selectedItems: [{ id: 'file-1', title: 'Notes.pdf' }],
        formData: {
          SelectDocumentSpaceType: 'projects',
          [getDocumentSpaceWidgetName('projects')]: 'Project Main',
          [getDocumentTypeWidgetName('projects')]: 'communication-project',
          SelectFiles: ['file-1'],
        },
      });

      expect(capturedContexts).toHaveLength(1);
      expect(capturedContexts[0].selectedLogId).toBeUndefined();
    });

    it('forwards validated ambiguous SelectDocumentLog exclusively through reqDocumentRunner onto WorkspaceExecutionContext.selectedLogId while stripping it from Document.data (#351)', async () => {
      const mockSpaceService = {
        getAllTypes: () => [
          {
            id: 'projects',
            displayName: 'Projects',
            spaceSchema: {
              allowedDocumentTypes: ['communication-project'],
              defaultDocumentType: 'communication-project',
            },
            storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
          },
        ],
        getCollection: vi.fn().mockResolvedValue({
          spaces: [
            {
              id: 'proj-1',
              typeId: 'projects',
              name: 'Project Main',
              abstractStorageId: 'drive-proj-1',
            },
          ],
        }),
      } as unknown as DocumentSpaceService;

      const capturedContexts: WorkspaceExecutionContext[] = [];
      const capturedRequestContexts: Array<WorkspaceExecutionContext | undefined> = [];
      const mockProcessDocument = vi.fn().mockResolvedValue({ success: true });
      const mockDocService = {
        processDocument: mockProcessDocument,
      } as unknown as DocumentService;

      const documentLogPort: UiProcessDocumentLogPort = {
        requiresDocumentLog: vi.fn().mockResolvedValue(true),
        resolveLog: vi.fn().mockResolvedValue({
          status: 'ambiguous',
          candidates: [
            { id: 'log-1', name: 'Project Main Document Log' },
            { id: 'log-2', name: 'Project Main Document Log Archive' },
          ],
        }),
        copyLog: vi.fn(),
      };

      const wiring = createUiProcessManagerWiring({
        manifestProvider: mockManifestProvider,
        createDocumentSpaceService: () => mockSpaceService,
        createDocumentService: (ctx, reqCtx) => {
          capturedContexts.push(ctx);
          capturedRequestContexts.push(reqCtx);
          return mockDocService;
        },
        createDocumentLogPort: () => documentLogPort,
      });

      const outerContext: WorkspaceExecutionContext = {
        selectedLogId: 'spoofed-incoming-id',
        actionName: 'processDocument',
        parameters: {
          action: 'processDocument',
          previousSpaceId: 'proj-1',
          previousSelectedLogId: 'log-2',
        },
        selectedItems: [{ id: 'file-1', title: 'Submittal.pdf' }],
        formData: {
          SelectDocumentSpaceType: 'projects',
          [getDocumentSpaceWidgetName('projects')]: 'Project Main',
          [getDocumentTypeWidgetName('projects')]: 'communication-project',
          SelectFiles: ['file-1'],
          SelectDocumentLog: 'log-2',
          contact_communication_project: 'PMG',
        },
      };

      const response = await wiring.requestScopedWrapper.processUiEvent(outerContext);

      const typedResponse = response as GoogleWorkspaceActionResponse;
      expect(typedResponse.action?.notification).toBeUndefined();
      expect(typedResponse.action?.navigations?.[0]?.pushCard?.header.title).toBe(
        'Communication Project Filed'
      );
      expect(capturedContexts).toHaveLength(1);
      expect(capturedContexts[0].selectedLogId).toBe('log-2');
      expect(capturedContexts[0]).not.toBe(outerContext);
      expect(capturedRequestContexts[0]).toBe(outerContext);
      expect(mockProcessDocument).toHaveBeenCalledTimes(1);
      const passedDoc = mockProcessDocument.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(passedDoc.data).not.toHaveProperty('SelectDocumentLog');
    });
  });

  describe('copyDocumentLog LookupOptions invalidation seam (#359)', () => {
    it('invalidates memoized missing_log for space.abstractStorageId before SchemaDrivenUi.generateView runs so ready options load immediately', async () => {
      const localManifestProvider: RawManifestProviderPort = {
        getRawManifest: vi.fn().mockResolvedValue({
          documentTypes: ['./document-types/submittal-arch.json'],
          configuration: {
            workspace: {
              defaultDocumentType: 'submittal-arch',
              defaultDocumentSpaceType: 'projects',
            },
          },
        }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'submittal-arch',
          name: 'Submittal Arch',
          documentSchema: {
            fields: [
              {
                key: 'status',
                name: 'Status',
                type: 'string',
                options: { source: 'statuses', key: 'key' },
              },
            ],
            optionSources: {
              statuses: { provider: 'document_log', properties: ['key'] },
            },
          },
          documentUiSchema: {
            layout: ['status'],
            fields: {
              status: { widget: 'selectionInput', label: 'Status' },
            },
          },
        }),
      };

      const mockSpaceService = {
        getAllTypes: () => [
          {
            id: 'projects',
            displayName: 'Projects',
            spaceSchema: {
              allowedDocumentTypes: ['submittal-arch'],
              defaultDocumentType: 'submittal-arch',
            },
            storageConfig: { provider: 'google_drive', fetchMethod: 'shared_drives' },
          },
        ],
        getCollection: vi.fn().mockResolvedValue({
          spaces: [
            {
              id: 'proj-1',
              typeId: 'projects',
              name: 'Project Main',
              abstractStorageId: 'drive-proj-1',
            },
          ],
        }),
      } as unknown as DocumentSpaceService;

      let copied = false;
      const callOrder: string[] = [];

      const readOptionTables = vi.fn().mockImplementation(async () => {
        if (!copied) {
          return {
            status: 'missing_log' as const,
            expectedFolderPath: '1 Admin',
            tables: {},
          };
        }
        return {
          status: 'ready' as const,
          spreadsheetId: 'log-copied-1',
          tables: {
            statuses: {
              status: 'ready' as const,
              tuples: [{ key: 'Open' }, { key: 'In Review' }],
            },
          },
        };
      });

      const mockDocLogService = {
        readOptionTables,
      } as unknown as DocumentLogPort;

      const lookupOptionsWiring = createLookupOptionsWiring({
        manifestProvider: localManifestProvider,
        getDocumentLogService: () => mockDocLogService,
        getDocumentSpaceService: () => mockSpaceService,
      });

      const documentLogPort: UiProcessDocumentLogPort = {
        requiresDocumentLog: vi.fn().mockResolvedValue(true),
        resolveLog: vi.fn().mockImplementation(async () =>
          copied
            ? { status: 'resolved', candidate: { id: 'log-copied-1', name: 'Project Main Document Log' } }
            : { status: 'missing', expectedFolderPath: '1 Admin' }
        ),
        copyLog: vi.fn().mockImplementation(async () => {
          callOrder.push('copyLog');
          copied = true;
          return {
            created: true,
            candidate: { id: 'log-copied-1', name: 'Project Main Document Log' },
            folderPath: '1 Admin',
          };
        }),
      };

      const requestContext: WorkspaceExecutionContext = {
        hostApp: 'DRIVE',
        actionName: 'copyDocumentLog',
        parameters: { action: 'copyDocumentLog', previousSpaceId: 'proj-1' },
        selectedItems: [{ id: 'file-1', title: '071200-001.pdf' }],
        formData: {
          SelectDocumentSpaceType: 'projects',
          [getDocumentSpaceWidgetName('projects')]: 'Project Main',
          [getDocumentTypeWidgetName('projects')]: 'submittal-arch',
          SelectFiles: ['file-1'],
        },
      };

      // Pre-warm per-request LookupOptions memoization with missing_log in the same WorkspaceExecutionContext
      const sharedLookup = lookupOptionsWiring.getPerRequestLookupOptions(requestContext);
      const prewarmFetcher = lookupOptionsWiring.createOptionsFetcher(requestContext);
      const prewarmResult = await prewarmFetcher.fetchOptions([{ sourceKey: 'statuses' }], {
        spaceId: 'proj-1',
        documentTypeKey: 'submittal-arch',
      });
      expect(prewarmResult.statuses.status).toBe('missing_log');
      expect(readOptionTables).toHaveBeenCalledTimes(1);

      const rawInvalidate = sharedLookup.invalidate.bind(sharedLookup);
      const invalidateSpy = vi.spyOn(sharedLookup, 'invalidate').mockImplementation((scope) => {
        callOrder.push(`invalidate:${scope?.spaceId ?? 'all'}`);
        rawInvalidate(scope);
      });

      const wiring = createUiProcessManagerWiring({
        manifestProvider: localManifestProvider,
        createDocumentSpaceService: () => mockSpaceService,
        createDocumentLogPort: () => documentLogPort,
        getLookupOptionsInvalidator: (ctx) => lookupOptionsWiring.getPerRequestLookupOptions(ctx),
        createSchemaDrivenUiService: (ctx) => {
          const uiService = createSchemaDrivenUiWiring({
            manifestProvider: localManifestProvider,
            optionsFetcher: lookupOptionsWiring.createOptionsFetcher(ctx),
          }).schemaDrivenUiService;
          const originalGenerateView = uiService.generateView.bind(uiService);
          vi.spyOn(uiService, 'generateView').mockImplementation(async (params) => {
            callOrder.push('generateView');
            return originalGenerateView(params);
          });
          return uiService;
        },
      });

      const response = (await wiring.requestScopedWrapper.processUiEvent(
        requestContext
      )) as GoogleWorkspaceActionResponse;

      expect(callOrder).toEqual([
        'copyLog',
        'invalidate:drive-proj-1',
        'invalidate:proj-1',
        'generateView',
      ]);
      expect(invalidateSpy).toHaveBeenCalledWith({ spaceId: 'drive-proj-1' });
      expect(invalidateSpy).toHaveBeenCalledWith({ spaceId: 'proj-1' });
      expect(readOptionTables).toHaveBeenCalledTimes(2);

      const updateCard = response.action?.navigations?.[0]?.updateCard;
      expect(updateCard).toBeDefined();
      const dataSection = updateCard!.sections?.find((s) => s.header === 'Document Data');
      const statusWidget = dataSection?.widgets?.find(
        (w) => w.selectionInput?.name === getDocumentInfoWidgetName('status', 'submittal-arch')
      );
      expect(statusWidget?.selectionInput?.items).toEqual([
        { text: 'Open', value: 'Open' },
        { text: 'In Review', value: 'In Review' },
      ]);
    });

    it('forwards intent.lockedFields from UiProcessOrchestrator into SchemaDrivenUiService.generateView', async () => {
      const mockOrchestrator = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'drive-document-process-card',
          documentTypeKey: 'submittal-ffe',
          formData: { specTag: 'AC102' },
          lockedFields: { specTitle: 'HOOK' },
          isUpdateCard: true,
        }),
      };
      const mockSchemaDrivenUi = {
        generateView: vi.fn().mockResolvedValue({
          id: 'drive-document-process-card',
          sections: [
            {
              widgets: [{ decoratedText: { topLabel: 'Spec Title', text: 'HOOK', wrapText: true } }],
            },
          ],
        }),
      } as unknown as SchemaDrivenUiService;

      const wrapper = createUiProcessRequestWrapper(mockOrchestrator, mockSchemaDrivenUi);
      await wrapper({ formData: {} });

      expect(mockSchemaDrivenUi.generateView).toHaveBeenCalledWith(
        expect.objectContaining({
          lockedFields: { specTitle: 'HOOK' },
        })
      );
    });

    it('maps ProcessDocumentResult into DocumentExecutionOutcome with full parity across fallbackDocumentRunner and reqDocumentRunner, pushes document-success-card, and emits popToRoot+updateCard on startOver (#382)', async () => {
      const richProcessResult = {
        success: true as const,
        workflowName: 'SubmittalReceived',
        completedStepCount: 2,
        data: {
          type: 'communication-project',
          data: { contact: 'Alice Corp', date: '260920' },
        },
        activities: [],
        outputs: [],
        stepResults: [
          {
            stepId: 'moveFiles',
            activityType: 'MOVE_FILE',
            output: {
              success: true,
              files: [
                {
                  id: 'moved-1',
                  name: 'Filed.pdf',
                  parentId: 'folder-1',
                  parentName: 'Communications',
                  parentUri: 'https://drive.google.com/drive/folders/folder-1',
                  uri: 'https://drive.google.com/file/d/moved-1/view',
                },
              ],
              contextVariables: { notices: ['Fallback notice'] },
            },
          },
        ],
        contextVariables: {
          notices: ['Fallback notice'],
          documentLogWrite: {
            sheetName: 'Comm Log',
            sheetId: 0,
            rowNumber: 12,
            action: 'inserted' as const,
            uri: 'https://docs.google.com/spreadsheets/d/log-1/edit#gid=0&range=12:12',
          },
        },
      };

      const fallbackDocService = {
        processDocument: vi.fn().mockResolvedValue(richProcessResult),
      } as unknown as DocumentService;

      const fallbackWiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        documentService: fallbackDocService,
      });

      const reqDocService = {
        processDocument: vi.fn().mockResolvedValue(richProcessResult),
      } as unknown as DocumentService;

      const reqWiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        createDocumentService: () => reqDocService,
      });

      const submitCtx: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'Communication Project',
          SelectFiles: 'file-123',
          contact: 'Alice Corp',
          date: '260920',
        },
        selectedItems: [{ id: 'file-123' }],
      };

      for (const wiring of [fallbackWiring, reqWiring]) {
        const res = (await wiring.requestScopedWrapper.processUiEvent(
          submitCtx
        )) as GoogleWorkspaceActionResponse;

        expect(res.action?.notification).toBeUndefined();
        const pushCard = res.action?.navigations?.[0]?.pushCard;
        expect(pushCard).toBeDefined();
        expect(pushCard?.header.title).toBe('Communication Project Filed (with Warnings)');
        expect(pushCard?.header.subtitle).toBe('Project Alpha');
        expect(pushCard?.sections[0].widgets[0].textParagraph?.text).toBe(
          'Filed via <b>SubmittalReceived</b>'
        );
        expect(pushCard?.sections[0].widgets[1].textParagraph?.text).toContain('Fallback notice');
        const summarySec = pushCard?.sections.find((s) => s.header === 'Summary');
        expect(summarySec?.widgets[0].decoratedText?.text).toBe('<b>Comm Log</b> • Row 12');
        expect(summarySec?.widgets[0].decoratedText?.button).toEqual({
          text: 'Open Log',
          onClick: {
            openLink: {
              url: 'https://docs.google.com/spreadsheets/d/log-1/edit#gid=0&range=12:12',
              openAs: 'FULL_SIZE',
            },
          },
        });
        const foldersSec = pushCard?.sections.find((s) => s.header === 'Folders');
        expect(foldersSec?.widgets[0].decoratedText?.text).toBe('Communications');
        expect(foldersSec?.widgets[0].decoratedText?.button?.onClick).toEqual({
          openLink: {
            url: 'https://drive.google.com/drive/folders/folder-1',
            openAs: 'FULL_SIZE',
          },
        });
        const filesSec = pushCard?.sections.find((s) => s.header === 'Created & Filed');
        expect(filesSec?.widgets[0].decoratedText?.text).toBe('Filed.pdf');
        expect(filesSec?.widgets[0].decoratedText?.button?.onClick).toEqual({
          openLink: {
            url: 'https://drive.google.com/file/d/moved-1/view',
            openAs: 'FULL_SIZE',
          },
        });
      }

      const startOverRes = (await reqWiring.requestScopedWrapper.processUiEvent({
        actionName: 'startOver',
        selectedItems: [{ id: 'file-123', title: 'Sample.pdf' }],
      })) as GoogleWorkspaceActionResponse;

      expect(startOverRes.action?.navigations).toHaveLength(2);
      expect(startOverRes.action?.navigations?.[0]).toEqual({ popToRoot: true });
      expect(startOverRes.action?.navigations?.[1]?.updateCard?.header.title).toBe('INC-IO Engine');
    });

    it('routes partial failures (completedStepCount >= 1 or Step 1 batch files) to Partial Failure Success Card and zero-effect failures to inline validationErrors across both runners (#386)', async () => {
      const batchFailureResult = {
        success: false as const,
        errors: ['Permission denied on second file'],
        failedStepId: 'moveFiles',
        workflowName: 'FileCommProject',
        completedStepCount: 0,
        data: {
          type: 'communication-project',
          data: { contact: 'Alice Corp', date: '260920' },
        },
        activities: [],
        outputs: [],
        stepResults: [
          {
            stepId: 'moveFiles',
            activityType: 'MOVE_FILE',
            output: {
              success: false,
              error: 'Permission denied on second file',
              files: [
                {
                  id: 'moved-1',
                  name: 'First.pdf',
                  parentId: 'folder-1',
                  parentName: 'Communications',
                  parentUri: 'https://drive.google.com/drive/folders/folder-1',
                  uri: 'https://drive.google.com/file/d/moved-1/view',
                },
              ],
            },
          },
        ],
        files: [
          {
            id: 'moved-1',
            name: 'First.pdf',
            parentId: 'folder-1',
            parentName: 'Communications',
            parentUri: 'https://drive.google.com/drive/folders/folder-1',
            uri: 'https://drive.google.com/file/d/moved-1/view',
          },
        ],
        contextVariables: {
          notices: ['Early fallback notice'],
        },
      };

      const zeroEffectFailureResult = {
        success: false as const,
        errors: ['Invalid payload field'],
        workflowName: 'FileCommProject',
        completedStepCount: 0,
        stepResults: [],
        files: [],
      };

      const fallbackDocService = {
        processDocument: vi
          .fn()
          .mockResolvedValueOnce(batchFailureResult)
          .mockResolvedValueOnce(zeroEffectFailureResult),
      } as unknown as DocumentService;

      const reqDocService = {
        processDocument: vi
          .fn()
          .mockResolvedValueOnce(batchFailureResult)
          .mockResolvedValueOnce(zeroEffectFailureResult),
      } as unknown as DocumentService;

      const fallbackWiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        documentService: fallbackDocService,
      });

      const reqWiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: mockManifestProvider,
        createDocumentService: () => reqDocService,
      });

      const submitCtx: WorkspaceExecutionContext = {
        actionName: 'processDocument',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'Communication Project',
          SelectFiles: 'file-123',
        },
        selectedItems: [{ id: 'file-123' }],
      };

      for (const wiring of [fallbackWiring, reqWiring]) {
        const partialRes = (await wiring.requestScopedWrapper.processUiEvent(
          submitCtx
        )) as GoogleWorkspaceActionResponse;

        expect(partialRes.action?.notification).toBeUndefined();
        const pushCard = partialRes.action?.navigations?.[0]?.pushCard;
        expect(pushCard).toBeDefined();
        expect(pushCard?.header.title).toBe('Communication Project \u2014 Partial Failure');
        expect(pushCard?.sections[0].widgets[0].textParagraph?.text).toContain('moveFiles');
        expect(pushCard?.sections[0].widgets[0].textParagraph?.text).toContain(
          'Permission denied on second file'
        );
        expect(pushCard?.sections[0].widgets[0].textParagraph?.text).toContain('0 completed steps');
        expect(pushCard?.sections[0].widgets[1].textParagraph?.text).toContain(
          'Early fallback notice'
        );
        const filesSec = pushCard?.sections.find((s) => s.header === 'Created & Filed');
        expect(filesSec?.widgets[0].decoratedText?.text).toBe('First.pdf');

        const zeroRes = (await wiring.requestScopedWrapper.processUiEvent(
          submitCtx
        )) as GoogleWorkspaceActionResponse;
        const updateCard = zeroRes.action?.navigations?.[0]?.updateCard;
        expect(updateCard).toBeDefined();
        expect(
          updateCard?.sections.some((s) =>
            s.widgets.some((w) => w.textParagraph?.text?.includes('Invalid payload field'))
          )
        ).toBe(true);
      }
    });

    it('exposes manifestPort handle for startup hydration and reuses cached schemas across requests (#464)', async () => {
      const getRawManifest = vi.fn().mockResolvedValue({
        documentTypes: ['schemas/comm-project.json'],
      });
      const readParsedSchema = vi.fn().mockResolvedValue({
        key: 'comm-project',
        name: 'Communication Project',
        documentSchema: { fields: [{ key: 'title' }] },
        documentUiSchema: { layout: ['title'], fields: { title: { label: 'Title' } } },
      });

      const wiring = createUiProcessManagerWiring({
        configProvider: mockConfigProvider,
        documentSpaceService: mockDocumentSpaceService,
        manifestProvider: { getRawManifest, readParsedSchema },
        schemaDrivenUiService: {
          generateView: vi.fn().mockResolvedValue({
            viewId: 'form',
            title: 'Form',
            sections: [{ widgets: [{ textParagraph: { text: 'ok' } }] }],
          }),
        } as unknown as SchemaDrivenUiService,
        evaluateFormChange: (formData) => ({
          computedData: formData,
          hiddenFields: [],
          disabledFields: [],
        }),
      });

      await wiring.manifestPort.initialize();
      await wiring.manifestPort.initialize();

      expect(getRawManifest).toHaveBeenCalledTimes(1);
      expect(readParsedSchema).toHaveBeenCalledTimes(1);

      const formChangeCtx: WorkspaceExecutionContext = {
        actionName: 'onFormChange',
        formData: {
          SelectDocumentSpaceType: 'projects',
          SelectDocumentSpace: 'Project Alpha',
          SelectDocumentType: 'comm-project',
          title: 'Hello',
        },
      };

      await wiring.requestScopedWrapper.processUiEvent(formChangeCtx);
      await wiring.requestScopedWrapper.processUiEvent(formChangeCtx);

      const schemas = await wiring.manifestPort.getDocumentTypeSchemas('comm-project');
      expect((schemas.uiSchema as { evaluationOrder?: string[] }).evaluationOrder).toEqual(['title']);
      expect(getRawManifest).toHaveBeenCalledTimes(1);
      expect(readParsedSchema).toHaveBeenCalledTimes(1);
    });
  });

  describe('CQRS Picker openLink injection and loginHint (#512)', () => {
    it('omits pickerLaunch before generateView when pickerConfig is absent', async () => {
      const mockOrchestrator: UiProcessOrchestratorPort = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'workspace-addon-main',
          pickerLaunch: { contextKey: 'drive:homepage', host: 'drive' },
        }),
      };
      const generateView = vi.fn().mockResolvedValue({
        id: 'workspace-addon-main',
        sections: [{ widgets: [{ textParagraph: { text: 'ok' } }] }],
      });

      const wrapper = createUiProcessRequestWrapper(mockOrchestrator, {
        generateView,
      } as unknown as SchemaDrivenUiService);

      await wrapper.processUiEvent({ hostApp: 'DRIVE' });

      expect(generateView).toHaveBeenCalledTimes(1);
      const req = generateView.mock.calls[0]?.[0] as Record<string, unknown>;
      expect('pickerLaunch' in req).toBe(false);
    });

    it('forwards pickerLaunch when pickerConfig is present and rewrites pickerLaunch to openLink (OVERLAY + RELOAD) with encoded loginHint', async () => {
      const mockOrchestrator: UiProcessOrchestratorPort = {
        processUiEvent: vi.fn().mockResolvedValue({
          type: 'render',
          viewId: 'workspace-addon-main',
          pickerLaunch: { contextKey: 'drive:items:id-1,id-2', host: 'drive' },
        }),
      };
      const generateView = vi.fn().mockResolvedValue({
        id: 'workspace-addon-main',
        sections: [
          {
            header: 'File Selection',
            collapsible: false,
            widgets: [
              { textParagraph: { text: 'No files selected.' } },
              {
                buttonList: {
                  buttons: [
                    {
                      text: 'Browse / Upload Files',
                      onClick: {
                        pickerLaunch: { contextKey: 'drive:items:id-1,id-2', host: 'drive' },
                      },
                    },
                  ],
                },
              },
              {
                textParagraph: {
                  text: 'Selecting files reloads this card and resets unsaved edits.',
                },
              },
            ],
          },
        ],
      });

      const wrapper = createUiProcessRequestWrapper(
        mockOrchestrator,
        { generateView } as unknown as SchemaDrivenUiService,
        { pickerUrl: 'https://picker.example.com', pickerEnv: 'prod' }
      );

      const cardResponse = (await wrapper.processUiEvent({
        hostApp: 'DRIVE',
        userEmail: 'alice+test@example.com',
      })) as {
        action: {
          navigations: Array<{
            pushCard: {
              sections: Array<{
                widgets: Array<{
                  buttonList?: {
                    buttons: Array<{
                      text: string;
                      onClick: {
                        openLink?: { url: string; openAs?: string; onClose?: string };
                      };
                    }>;
                  };
                }>;
              }>;
            };
          }>;
        };
      };

      expect(generateView).toHaveBeenCalledWith(
        expect.objectContaining({
          pickerLaunch: { contextKey: 'drive:items:id-1,id-2', host: 'drive' },
        })
      );

      const section = cardResponse.action.navigations[0].pushCard.sections[0];
      expect(section.widgets).toHaveLength(3);
      const openLink = section.widgets[1].buttonList?.buttons[0].onClick.openLink;
      expect(openLink).toEqual({
        url: 'https://picker.example.com/?contextKey=drive%3Aitems%3Aid-1%2Cid-2&host=drive&loginHint=alice%2Btest%40example.com',
        openAs: 'OVERLAY',
        onClose: 'RELOAD',
      });
    });

    it('omits loginHint from openLink URL when userEmail is absent', async () => {
      const mapped = mapUiViewToWorkspaceUiView(
        {
          id: 'workspace-addon-main',
          sections: [
            {
              widgets: [
                {
                  buttonList: {
                    buttons: [
                      {
                        text: 'Browse / Upload Files',
                        onClick: {
                          pickerLaunch: { contextKey: 'gmail:message:msg-1', host: 'gmail' },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
        undefined,
        {
          pickerConfig: { pickerUrl: 'https://picker.example.com/', pickerEnv: 'dev' },
        }
      );

      const firstWidget = mapped.sections[0].widgets[0] as {
        buttonList?: { buttons: Array<{ onClick?: unknown }> };
      };
      expect(firstWidget.buttonList?.buttons[0].onClick).toEqual({
        openLink: {
          url: 'https://picker.example.com/?contextKey=gmail%3Amessage%3Amsg-1&host=gmail',
          openAs: 'OVERLAY',
          onClose: 'RELOAD',
        },
      });
    });
  });
});



