import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { UiViewModel, UiViewActionSchema, type UiView } from '../domain';
import {
  WorkspaceAddonAdapter,
  WORKSPACE_ADDON_VIEW_ID,
  GmailWorkspaceAddonAdapter,
  GMAIL_WORKSPACE_ADDON_VIEW_ID,
  createWorkspaceAddonViewSchema,
  extractGmailActionParameters,
} from './workspace-addon.adapter';
import type { DocumentLogPanelContext, UiViewAdapterContext } from '../ports';
import { PRIMARY_ACTION_BUTTON_COLOR } from '../blocks/common';

describe('WorkspaceAddonAdapter', () => {
  let adapter: WorkspaceAddonAdapter;

  const assertValidAgnosticAction = (action: unknown): void => {
    expect(action).toBeDefined();
    expect(Value.Check(UiViewActionSchema, action)).toBe(true);
  };

  const assertValidUiView = (view: UiView): void => {
    expect(Value.Check(UiViewModel, view)).toBe(true);
  };

  const createContext = (
    overrides?: Partial<UiViewAdapterContext>
  ): UiViewAdapterContext => ({
    viewId: adapter.viewId,
    ...overrides,
  });

  beforeEach(() => {
    adapter = new WorkspaceAddonAdapter();
  });

  it('initializes with hard-coded viewId and standard process header per ADR-0010', async () => {
    expect(adapter.viewId).toBe(WORKSPACE_ADDON_VIEW_ID);

    const view = await adapter.composeView(createContext());
    expect(view.id).toBe(WORKSPACE_ADDON_VIEW_ID);
    expect(view.header?.title).toBe('INC-IO Engine');
    expect(view.header?.subtitle).toBe('Process Document');
    assertValidUiView(view);
  });

  it('composes minimal view containing admin section when context is sparse', async () => {
    const view = await adapter.composeView(createContext());
    expect(view.sections).toHaveLength(1);
    expect(view.sections[0].header).toBe('Admin');
    assertValidUiView(view);
  });

  it('orchestrates status message block first when validation errors are provided', async () => {
    const context = createContext({
      validationErrors: ['Document title is required', 'Cost must be positive'],
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(2);
    expect(view.sections[0].widgets[0].textParagraph?.text).toContain('Document title is required');
    expect(view.sections[0].widgets[0].textParagraph?.text).toContain('Cost must be positive');
    expect(view.sections[1].header).toBe('Admin');
    assertValidUiView(view);
  });

  it('orchestrates status message block first when statusMessages are provided', async () => {
    const context = createContext({
      statusMessages: ['Folder "Communications" was not found in the selected Document Space.'],
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(2);
    expect(view.sections[0].widgets[0].textParagraph?.text).toBe(
      'Status:\nFolder "Communications" was not found in the selected Document Space.'
    );
    expect(view.sections[1].header).toBe('Admin');
    assertValidUiView(view);
  });

  it('orchestrates both statusMessages and validationErrors in order within status section', async () => {
    const context = createContext({
      statusMessages: ['Folder "Communications" was not found in the selected Document Space.'],
      validationErrors: ['Document title is required'],
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(2);
    expect(view.sections[0].widgets).toHaveLength(2);
    expect(view.sections[0].widgets[0].textParagraph?.text).toBe(
      'Status:\nFolder "Communications" was not found in the selected Document Space.'
    );
    expect(view.sections[0].widgets[1].textParagraph?.text).toBe('Validation Errors:\nDocument title is required');
    expect(view.sections[1].header).toBe('Admin');
    assertValidUiView(view);
  });

  it('omits status message block when statusMessages and validationErrors are empty arrays', async () => {
    const context = createContext({
      statusMessages: [],
      validationErrors: [],
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(1);
    expect(view.sections[0].header).toBe('Admin');
    assertValidUiView(view);
  });

  it('orchestrates selection section with action triggers when selectionState is present', async () => {
    const context = createContext({
      selectionState: {
        spaceTypes: [{ text: 'Department', value: 'dept' }],
        spaces: ['Engineering'],
        documentTypes: [{ text: 'Invoice', value: 'inv' }],
      },
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(3);
    const selectionSection = view.sections[0];
    expect(selectionSection.header).toBe('Document Type');
    expect(selectionSection.widgets).toHaveLength(3);
    expect(selectionSection.widgets[0].selectionInput?.onChangeAction).toEqual({
      action: 'onSpaceTypeChange',
    });
    expect(selectionSection.widgets[1].textInput?.onChangeAction).toEqual({
      action: 'onFormChange',
    });
    expect(selectionSection.widgets[2].selectionInput?.onChangeAction).toEqual({
      action: 'onDocumentTypeChange',
    });
    assertValidUiView(view);
  });

  it('passes formData to selection section to retain Document Space value', async () => {
    const context = createContext({
      selectionState: {
        spaceTypes: [{ text: 'Department', value: 'dept', selected: true }],
        spaces: ['Engineering'],
        documentTypes: [{ text: 'Invoice', value: 'inv' }],
      },
      formData: {
        SelectDocumentSpace_dept: 'Engineering Space 101',
      },
    });

    const view = await adapter.composeView(context);
    const selectionSection = view.sections[0];
    expect(selectionSection.widgets[1].textInput?.value).toBe('Engineering Space 101');
    expect(selectionSection.widgets[1].textInput?.onChangeAction).toEqual({
      action: 'onFormChange',
    });
    assertValidUiView(view);
  });

  it('orchestrates file selection section immediately after document type when selectionState is present', async () => {
    const context = createContext({
      selectionState: {
        spaceTypes: [{ text: 'Department', value: 'dept' }],
        spaces: ['Engineering'],
        documentTypes: [{ text: 'Invoice', value: 'inv' }],
        files: [{ text: 'File 1.pdf', value: 'file-1', selected: true }],
      },
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(3);
    expect(view.sections[0].header).toBe('Document Type');
    expect(view.sections[1].header).toBe('File Selection');
    expect(view.sections[1].collapsible).toBe(true);
    expect(view.sections[1].widgets[0].selectionInput?.type).toBe('CHECK_BOX');
    expect(view.sections[1].widgets[0].selectionInput?.name).toBe('SelectFiles');
    expect(view.sections[1].widgets[0].selectionInput?.items).toEqual([
      { text: 'File 1.pdf', value: 'file-1', selected: true },
    ]);
    expect(view.sections[2].header).toBe('Admin');
    assertValidUiView(view);
  });

  it('renders file selection section with empty text when files is omitted from selectionState', async () => {
    const context = createContext({
      selectionState: {
        spaceTypes: [{ text: 'Department', value: 'dept' }],
        spaces: ['Engineering'],
        documentTypes: [{ text: 'Invoice', value: 'inv' }],
      },
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(3);
    expect(view.sections[0].header).toBe('Document Type');
    expect(view.sections[1].header).toBe('File Selection');
    expect(view.sections[1].widgets[0].textParagraph?.text).toBe('No files selected.');
    expect(view.sections[2].header).toBe('Admin');
    assertValidUiView(view);
  });

  it('orchestrates document info section when documentSchema and uiSchema are provided', async () => {
    const context = createContext({
      documentSchema: {
        fields: [
          { key: 'invoiceNumber', type: 'string' },
          { key: 'totalAmount', type: 'number' },
        ],
      },
      uiSchema: {
        layout: ['invoiceNumber', 'totalAmount'],
        fields: {
          invoiceNumber: { label: 'Invoice #' },
          totalAmount: { label: 'Total ($)' },
        },
      },
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(2);
    const infoSection = view.sections[0];
    expect(infoSection.header).toBe('Document Data');
    expect(infoSection.widgets).toHaveLength(2);
    expect(infoSection.widgets[0].textInput?.label).toBe('Invoice #');
    expect(infoSection.widgets[1].textInput?.label).toBe('Total ($)');
    assertValidUiView(view);
  });

  it('namespaces document data widget names with documentTypeKey when provided in context', async () => {
    const context = createContext({
      documentTypeKey: 'invoice-doc',
      documentSchema: {
        fields: [
          { key: 'invoiceNumber', type: 'string' },
          { key: 'totalAmount', type: 'number' },
        ],
      },
      uiSchema: {
        layout: ['invoiceNumber', 'totalAmount'],
        fields: {
          invoiceNumber: { label: 'Invoice #' },
          totalAmount: { label: 'Total ($)' },
        },
      },
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(2);
    const infoSection = view.sections[0];
    expect(infoSection.header).toBe('Document Data');
    expect(infoSection.widgets).toHaveLength(3); // 2 inputs + Process Document button
    expect(infoSection.widgets[0].textInput?.name).toBe('invoiceNumber_invoice-doc');
    expect(infoSection.widgets[1].textInput?.name).toBe('totalAmount_invoice-doc');
    assertValidUiView(view);
  });

  it('propagates evaluationOrder from uiSchema to the UiView root', async () => {
    const context = createContext({
      uiSchema: {
        evaluationOrder: ['qty', 'unitPrice', 'total'],
      },
    });

    const view = await adapter.composeView(context);
    expect(view.evaluationOrder).toEqual(['qty', 'unitPrice', 'total']);
    assertValidUiView(view);
  });

  it('declaratively composes full end-to-end card with all sections in expected schema order', async () => {
    const context = createContext({
      validationErrors: ['Error A'],
      selectionState: {
        spaceTypes: [{ text: 'Default', value: 'default' }],
        spaces: ['Main'],
        documentTypes: [{ text: 'Form', value: 'form' }],
      },
      documentSchema: {
        fields: [{ key: 'title', type: 'string' }],
      },
      uiSchema: {
        layout: ['title'],
        fields: { title: { label: 'Title' } },
        evaluationOrder: ['title'],
      },
    });

    const view = await adapter.composeView(context);

    // Assert sections order per declarative schema:
    // 1. Status Message Section
    // 2. Document Type Selection Section
    // 3. File Selection Section
    // 4. Document Info Section
    // 5. Admin Section
    expect(view.sections).toHaveLength(5);
    expect(view.sections[0].widgets[0].textParagraph?.text).toContain('Error A');
    expect(view.sections[1].header).toBe('Document Type');
    expect(view.sections[2].header).toBe('File Selection');
    expect(view.sections[3].header).toBe('Document Data');
    expect(view.sections[4].header).toBe('Admin');
    expect(view.evaluationOrder).toEqual(['title']);
    assertValidUiView(view);
  });

  it('resolves human-readable document type names via DocumentTypeDisplayNameResolverPort when provided', async () => {
    const mockResolver = {
      getDisplayName: vi.fn().mockImplementation(async (key: string) => {
        if (key === 'inv') return 'Invoice Document';
        return undefined;
      }),
    };

    const customAdapter = new WorkspaceAddonAdapter(mockResolver);
    const context = createContext({
      selectionState: {
        spaceTypes: [{ text: 'Department', value: 'dept' }],
        spaces: ['Engineering'],
        documentTypes: [{ text: 'inv', value: 'inv' }],
      },
    });

    const view = await customAdapter.composeView(context);
    const selectionSection = view.sections[0];
    const docTypeDropdown = selectionSection.widgets[2].selectionInput;
    expect(docTypeDropdown?.items?.[0].text).toBe('Invoice Document');
    expect(docTypeDropdown?.items?.[0].value).toBe('inv');
    assertValidUiView(view);
  });

  it('renders Process Document button in Document Data section when documentTypeKey is provided', async () => {
    const context = createContext({
      documentTypeKey: 'invoice',
      documentSchema: {
        fields: [{ key: 'invoiceNumber', type: 'string' }],
      },
      uiSchema: {
        layout: ['invoiceNumber'],
        fields: { invoiceNumber: { label: 'Invoice #' } },
      },
    });

    const view = await adapter.composeView(context);
    expect(view.sections).toHaveLength(2);

    const infoSection = view.sections[0];
    expect(infoSection.header).toBe('Document Data');
    expect(infoSection.widgets).toHaveLength(2);
    expect(infoSection.widgets[0].textInput?.name).toBe('invoiceNumber_invoice');
    expect(PRIMARY_ACTION_BUTTON_COLOR).toBeDefined();
    expect(infoSection.widgets[1].buttonList?.buttons).toEqual([
      {
        text: 'Process Document',
        onClick: { action: 'processDocument' },
        color: PRIMARY_ACTION_BUTTON_COLOR,
      },
    ]);

    const adminSection = view.sections[1];
    expect(adminSection.header).toBe('Admin');
    expect(adminSection.widgets[0].buttonList?.buttons).toEqual([
      { text: 'Refresh Document', onClick: { action: 'refresh' } },
      { text: 'View Raw JSON', onClick: { action: 'viewJson' } },
    ]);
    assertValidUiView(view);
  });

  it('excludes Process Document button when documentTypeKey is empty or undefined', async () => {
    const contextUndefined = createContext({
      documentSchema: {
        fields: [{ key: 'invoiceNumber', type: 'string' }],
      },
    });

    const viewUndefined = await adapter.composeView(contextUndefined);
    assertValidUiView(viewUndefined);
    const infoSectionUndefined = viewUndefined.sections[0];
    expect(infoSectionUndefined.widgets.some((w) => w.buttonList !== undefined)).toBe(false);

    const contextEmpty = createContext({
      documentTypeKey: '',
      documentSchema: {
        fields: [{ key: 'invoiceNumber', type: 'string' }],
      },
    });

    const viewEmpty = await adapter.composeView(contextEmpty);
    assertValidUiView(viewEmpty);
    const infoSectionEmpty = viewEmpty.sections[0];
    expect(infoSectionEmpty.widgets.some((w) => w.buttonList !== undefined)).toBe(false);
  });

  describe('Agnostic UiAction and UiView Boundary Assertions', () => {
    it('strictly translates full context into agnostic UiView and UiActions without Google Workspace formats', async () => {
      const context = createContext({
        validationErrors: ['Missing required field "amount"'],
        selectionState: {
          spaceTypes: [
            { text: 'Engineering Space', value: 'eng-space', selected: true },
            { text: 'Operations Space', value: 'ops-space' },
          ],
          spaces: ['Eng-Project-Alpha', 'Eng-Project-Beta'],
          documentTypes: [
            { text: 'Invoice Doc', value: 'invoice-doc', selected: true },
            { text: 'Receipt Doc', value: 'receipt-doc' },
          ],
        },
        documentTypeKey: 'invoice-doc',
        documentSchema: {
          fields: [
            { key: 'amount', type: 'string', defaultValue: '100' },
            { key: 'status', type: 'string', options: ['PENDING', 'APPROVED'] },
          ],
        },
        uiSchema: {
          layout: ['amount', 'status'],
          fields: {
            amount: { label: 'Total Amount', onChange: true },
            status: { label: 'Approval Status', onChange: 'onStatusChanged' },
          },
          evaluationOrder: ['amount', 'status'],
        },
        formData: {
          'amount_invoice-doc': '250',
          status: 'PENDING',
        },
      });

      const view = await adapter.composeView(context);

      // 1. Boundary assertion: view strictly satisfies UiViewModel
      assertValidUiView(view);
      expect(view.id).toBe(WORKSPACE_ADDON_VIEW_ID);
      expect(view.header).toEqual({
        title: 'INC-IO Engine',
        subtitle: 'Process Document',
      });
      expect(view.evaluationOrder).toEqual(['amount', 'status']);
      expect(view.sections).toHaveLength(5);

      // 2. Section 0: Status message section
      const statusSection = view.sections[0];
      expect(statusSection.widgets[0].textParagraph?.text).toContain('Missing required field "amount"');

      // 3. Section 1: Document Type selection section
      const selectionSection = view.sections[1];
      expect(selectionSection.header).toBe('Document Type');
      expect(selectionSection.widgets).toHaveLength(3);

      const spaceTypeAction = selectionSection.widgets[0].selectionInput?.onChangeAction;
      assertValidAgnosticAction(spaceTypeAction);
      expect(spaceTypeAction).toEqual({ action: 'onSpaceTypeChange' });

      const spaceWidget = selectionSection.widgets[1].textInput;
      expect(spaceWidget?.name).toBe('SelectDocumentSpace_eng-space');
      expect(spaceWidget?.value).toBeUndefined();
      expect(spaceWidget?.autocomplete).toEqual([
        { text: 'Eng-Project-Alpha', value: 'Eng-Project-Alpha' },
        { text: 'Eng-Project-Beta', value: 'Eng-Project-Beta' },
      ]);

      const docTypeAction = selectionSection.widgets[2].selectionInput?.onChangeAction;
      assertValidAgnosticAction(docTypeAction);
      expect(docTypeAction).toEqual({ action: 'onDocumentTypeChange' });

      // 4. Section 2: File Selection section
      const fileSection = view.sections[2];
      expect(fileSection.header).toBe('File Selection');
      expect(fileSection.collapsible).toBe(true);

      // 5. Section 3: Document Info section
      const infoSection = view.sections[3];
      expect(infoSection.header).toBe('Document Data');
      expect(infoSection.widgets).toHaveLength(3); // 2 inputs + Process Document button

      const amountAction = infoSection.widgets[0].textInput?.onChangeAction;
      assertValidAgnosticAction(amountAction);
      expect(amountAction).toEqual({ action: 'onFormChange' });
      expect(infoSection.widgets[0].textInput?.value).toBe('250');

      const statusAction = infoSection.widgets[1].selectionInput?.onChangeAction;
      assertValidAgnosticAction(statusAction);
      expect(statusAction).toEqual({ action: 'onStatusChanged' });

      const processButton = infoSection.widgets[2].buttonList?.buttons[0];
      expect(processButton?.text).toBe('Process Document');
      assertValidAgnosticAction(processButton?.onClick);
      expect(processButton?.onClick).toEqual({ action: 'processDocument' });

      // 6. Section 4: Admin section
      const adminSection = view.sections[4];
      expect(adminSection.header).toBe('Admin');
      expect(adminSection.collapsible).toBe(true);

      const adminButtons = adminSection.widgets[0].buttonList?.buttons;
      expect(adminButtons).toHaveLength(2);
      assertValidAgnosticAction(adminButtons?.[0].onClick);
      expect(adminButtons?.[0].onClick).toEqual({ action: 'refresh' });
      assertValidAgnosticAction(adminButtons?.[1].onClick);
      expect(adminButtons?.[1].onClick).toEqual({ action: 'viewJson' });
    });

    it('strictly preserves agnostic boundaries when displayNameResolver asynchronously updates document types', async () => {
      const mockResolver = {
        getDisplayName: vi.fn().mockImplementation(async (key: string) => {
          if (key === 'doc-contract') return 'Legal Contract';
          return undefined; // fallback to raw text
        }),
      };

      const customAdapter = new WorkspaceAddonAdapter(mockResolver);
      const context = createContext({
        selectionState: {
          spaceTypes: [{ text: 'Legal', value: 'legal' }],
          spaces: [],
          documentTypes: [
            { text: 'Contract Key', value: 'doc-contract' },
            { text: 'Unknown Key', value: 'doc-unknown' },
          ],
        },
      });

      const view = await customAdapter.composeView(context);

      assertValidUiView(view);

      const selectionSection = view.sections[0];
      const docTypeItems = selectionSection.widgets[2].selectionInput?.items;
      expect(docTypeItems).toEqual([
        { text: 'Legal Contract', value: 'doc-contract' },
        { text: 'Unknown Key', value: 'doc-unknown' },
      ]);

      // Assert actions remain pure agnostic UiViewAction
      const docTypeAction = selectionSection.widgets[2].selectionInput?.onChangeAction;
      assertValidAgnosticAction(docTypeAction);
      expect(docTypeAction).toEqual({ action: 'onDocumentTypeChange' });
    });

    it('strictly preserves agnostic boundaries when only sparse context is provided', async () => {
      const view = await adapter.composeView(createContext());
      assertValidUiView(view);

      expect(view.sections).toHaveLength(1);
      const adminSection = view.sections[0];
      expect(adminSection.header).toBe('Admin');
      for (const btn of adminSection.widgets[0].buttonList?.buttons ?? []) {
        assertValidAgnosticAction(btn.onClick);
      }
    });

    it('translates document info without documentTypeKey maintaining agnostic boundary and omitting process button', async () => {
      const context = createContext({
        documentSchema: {
          fields: [
            { key: 'notes', type: 'string' },
          ],
        },
        uiSchema: {
          layout: ['notes'],
          fields: {
            notes: { label: 'General Notes', onChange: true },
          },
        },
      });

      const view = await adapter.composeView(context);
      assertValidUiView(view);

      expect(view.sections).toHaveLength(2);
      const infoSection = view.sections[0];
      expect(infoSection.header).toBe('Document Data');
      expect(infoSection.widgets).toHaveLength(1); // input only, no process button
      expect(infoSection.widgets[0].textInput?.name).toBe('notes');

      const onChangeAction = infoSection.widgets[0].textInput?.onChangeAction;
      assertValidAgnosticAction(onChangeAction);
      expect(onChangeAction).toEqual({ action: 'onFormChange' });
    });

    it('translates text input with options to agnostic autocomplete items', async () => {
      const context = createContext({
        documentTypeKey: 'report',
        documentSchema: {
          fields: [
            {
              key: 'category',
              type: 'string',
              options: ['Financial', 'Operational', 'Technical'],
            },
          ],
        },
        uiSchema: {
          layout: ['category'],
          fields: {
            category: { widget: 'textInput', label: 'Report Category' },
          },
        },
      });

      const view = await adapter.composeView(context);
      assertValidUiView(view);

      const infoSection = view.sections[0];
      const textInput = infoSection.widgets[0].textInput;
      expect(textInput?.autocomplete).toEqual([
        { text: 'Financial', value: 'Financial' },
        { text: 'Operational', value: 'Operational' },
        { text: 'Technical', value: 'Technical' },
      ]);
    });

    it('composes status and selection sections together without document info adhering to boundary', async () => {
      const context = createContext({
        validationErrors: ['Invalid document state'],
        selectionState: {
          spaceTypes: [{ text: 'Default Space', value: 'default-space' }],
          spaces: [],
          documentTypes: [{ text: 'Default Doc', value: 'default-doc' }],
        },
      });

      const view = await adapter.composeView(context);
      assertValidUiView(view);

      expect(view.sections).toHaveLength(4); // Status, Selection, File Selection, Admin
      expect(view.sections[0].widgets[0].textParagraph?.text).toContain('Invalid document state');
      expect(view.sections[1].header).toBe('Document Type');
      expect(view.sections[2].header).toBe('File Selection');
      expect(view.sections[3].header).toBe('Admin');

      assertValidAgnosticAction(view.sections[1].widgets[0].selectionInput?.onChangeAction);
      assertValidAgnosticAction(view.sections[1].widgets[2].selectionInput?.onChangeAction);
      assertValidAgnosticAction(view.sections[3].widgets[0].buttonList?.buttons[0].onClick);
    });
  });

  describe('createWorkspaceAddonViewSchema', () => {
    it('composes a view with the injected viewId', async () => {
      const composer = createWorkspaceAddonViewSchema({
        viewId: 'gmail-document-process-card',
      });

      const context: UiViewAdapterContext = {
        viewId: 'gmail-document-process-card',
      };

      const view = await composer(context);
      expect(view.id).toBe('gmail-document-process-card');
      expect(view.header?.title).toBe('INC-IO Engine');
      expect(view.header?.subtitle).toBe('Process Document');
      expect(view.sections).toHaveLength(1);
      expect(view.sections[0].header).toBe('Admin');
      assertValidUiView(view);
    });

    it('injects custom fileSelectionConfig section producer', async () => {
      const customSection = {
        header: 'Gmail Attachments',
        collapsible: true,
        widgets: [{ textParagraph: { text: '2 attachments found' } }],
      };

      const composer = createWorkspaceAddonViewSchema({
        viewId: 'gmail-document-process-card',
        fileSelectionConfig: () => customSection,
      });

      const context: UiViewAdapterContext = {
        viewId: 'gmail-document-process-card',
        selectionState: {
          spaceTypes: [{ text: 'Department', value: 'dept' }],
          spaces: ['Engineering'],
          documentTypes: [{ text: 'Invoice', value: 'inv' }],
        },
      };

      const view = await composer(context);
      expect(view.sections).toHaveLength(3);
      expect(view.sections[0].header).toBe('Document Type');
      expect(view.sections[1].header).toBe('Gmail Attachments');
      expect(view.sections[1].widgets[0].textParagraph?.text).toBe('2 attachments found');
      expect(view.sections[2].header).toBe('Admin');
      assertValidUiView(view);
    });

    it('defaults to standard file selection section when fileSelectionConfig is omitted', async () => {
      const composer = createWorkspaceAddonViewSchema({
        viewId: 'custom-view-card',
      });

      const context: UiViewAdapterContext = {
        viewId: 'custom-view-card',
        selectionState: {
          spaceTypes: [{ text: 'Department', value: 'dept' }],
          spaces: ['Engineering'],
          documentTypes: [{ text: 'Invoice', value: 'inv' }],
          files: [{ text: 'doc.pdf', value: 'f1', selected: true }],
        },
      };

      const view = await composer(context);
      expect(view.sections).toHaveLength(3);
      expect(view.sections[1].header).toBe('File Selection');
      expect(view.sections[1].widgets[0].selectionInput?.name).toBe('SelectFiles');
      expect(view.sections[1].widgets[0].selectionInput?.items).toEqual([
        { text: 'doc.pdf', value: 'f1', selected: true },
      ]);
      assertValidUiView(view);
    });

    it('executes shared async DocumentType display-name resolution pipeline', async () => {
      const mockResolver = {
        getDisplayName: vi.fn().mockImplementation(async (key: string) => {
          if (key === 'email-doc') return 'Resolved Email Document';
          return undefined;
        }),
      };

      const composer = createWorkspaceAddonViewSchema({
        viewId: 'gmail-document-process-card',
      });

      const context: UiViewAdapterContext = {
        viewId: 'gmail-document-process-card',
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'email-doc', value: 'email-doc' }],
        },
      };

      const view = await composer(context, mockResolver);
      expect(mockResolver.getDisplayName).toHaveBeenCalledWith('email-doc');
      const docTypeWidget = view.sections[0].widgets[2].selectionInput;
      expect(docTypeWidget?.items?.[0].text).toBe('Resolved Email Document');
      assertValidUiView(view);
    });

    it('supports direct invocation with (config, context, resolver)', async () => {
      const mockResolver = {
        getDisplayName: vi.fn().mockResolvedValue('Resolved Form'),
      };

      const context: UiViewAdapterContext = {
        viewId: 'direct-card',
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'form-key', value: 'form-key' }],
        },
      };

      const view = await createWorkspaceAddonViewSchema(
        { viewId: 'direct-card' },
        context,
        mockResolver
      );

      expect(view.id).toBe('direct-card');
      const docTypeWidget = view.sections[0].widgets[2].selectionInput;
      expect(docTypeWidget?.items?.[0].text).toBe('Resolved Form');
      assertValidUiView(view);
    });

    it('forwards custom getActionParameters onto the missing Document Log Copy Log button', async () => {
      const customParams = {
        customKey: 'custom-value',
        spaceMode: 'projects',
      };
      const getActionParameters = vi.fn(() => customParams);

      const composer = createWorkspaceAddonViewSchema({
        viewId: 'custom-card',
        getActionParameters,
      });

      const context: UiViewAdapterContext = {
        viewId: 'custom-card',
        uiContext: {
          'document-log': {
            status: 'missing',
            spaceName: 'Harborview Hotel',
            targetFolderPath: '1 Admin',
            targetFileName: 'Harborview Hotel Document Log',
          },
        },
      };

      const view = await composer(context);
      assertValidUiView(view);
      expect(getActionParameters).toHaveBeenCalledWith(context);

      const logSection = view.sections.find((s) => s.header === 'Document Log');
      expect(logSection).toBeDefined();
      const buttonListWidget = logSection?.widgets.find((w) => w.buttonList !== undefined);
      expect(buttonListWidget).toEqual({
        buttonList: {
          buttons: [
            {
              text: 'Copy Log',
              color: PRIMARY_ACTION_BUTTON_COLOR,
              onClick: {
                action: 'copyDocumentLog',
                parameters: customParams,
              },
            },
          ],
        },
      });
    });
  });

  describe('GmailWorkspaceAddonAdapter', () => {
    let gmailAdapter: GmailWorkspaceAddonAdapter;

    beforeEach(() => {
      gmailAdapter = new GmailWorkspaceAddonAdapter();
    });

    it('initializes with GMAIL_WORKSPACE_ADDON_VIEW_ID and standard header', async () => {
      expect(gmailAdapter.viewId).toBe(GMAIL_WORKSPACE_ADDON_VIEW_ID);
      expect(gmailAdapter.viewId).toBe('gmail-document-process-card');

      const view = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
      });

      expect(view.id).toBe(GMAIL_WORKSPACE_ADDON_VIEW_ID);
      expect(view.header?.title).toBe('INC-IO Engine');
      expect(view.header?.subtitle).toBe('Process Document');
      assertValidUiView(view);
    });

    it('renders non-collapsible file selection with SelectAttachments inputName and emptyText when no files', async () => {
      const view = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice' }],
          files: [],
        },
      });

      // Section 0 is document type selection, Section 1 is file selection, Section 2 is admin
      const fileSection = view.sections.find((s) => s.header === 'File Selection');
      expect(fileSection).toBeDefined();
      expect(fileSection?.collapsible).toBe(false);
      expect(fileSection?.widgets[0].textParagraph?.text).toBe('No attachments found.');
      assertValidUiView(view);
    });

    it('renders attachment checkboxes under SelectAttachments inputName when files are present', async () => {
      const view = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice' }],
          files: [
            { text: 'contract.pdf', value: 'att-1', selected: true },
            { text: 'invoice.pdf', value: 'att-2', selected: false },
          ],
        },
      });

      const fileSection = view.sections.find((s) => s.header === 'File Selection');
      expect(fileSection).toBeDefined();
      expect(fileSection?.collapsible).toBe(false);
      const widget = fileSection?.widgets[0].selectionInput;
      expect(widget).toBeDefined();
      expect(widget?.name).toBe('SelectAttachments');
      expect(widget?.type).toBe('CHECK_BOX');
      expect(widget?.items).toEqual([
        { text: 'contract.pdf', value: 'att-1', selected: true },
        { text: 'invoice.pdf', value: 'att-2', selected: false },
      ]);
      assertValidUiView(view);
    });

    it('produces SaveEmailToPdf SWITCH toggle in File Selection section reflecting formData', async () => {
      // Test when SaveEmailToPdf is true in formData
      const viewWithTrue = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        formData: { SaveEmailToPdf: true },
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice' }],
          files: [],
        },
      });

      const fileSectionTrue = viewWithTrue.sections.find((s) => s.header === 'File Selection');
      expect(fileSectionTrue).toBeDefined();
      expect(fileSectionTrue?.widgets).toHaveLength(2);
      expect(fileSectionTrue?.widgets[0].textParagraph?.text).toBe('No attachments found.');

      const switchTrue = fileSectionTrue?.widgets[1].selectionInput;
      expect(switchTrue).toBeDefined();
      expect(switchTrue?.name).toBe('SaveEmailToPdf');
      expect(switchTrue?.type).toBe('SWITCH');
      expect(switchTrue?.items).toEqual([
        { text: 'Save Email to PDF', value: 'true', selected: true },
      ]);
      assertValidUiView(viewWithTrue);

      // Test when SaveEmailToPdf is absent / false in formData
      const viewWithFalse = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        formData: {},
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice' }],
          files: [
            { text: 'doc.pdf', value: 'att-1', selected: true },
          ],
        },
      });

      const fileSectionFalse = viewWithFalse.sections.find((s) => s.header === 'File Selection');
      expect(fileSectionFalse).toBeDefined();
      expect(fileSectionFalse?.widgets).toHaveLength(2);
      expect(fileSectionFalse?.widgets[0].selectionInput?.name).toBe('SelectAttachments');

      const switchFalse = fileSectionFalse?.widgets[1].selectionInput;
      expect(switchFalse).toBeDefined();
      expect(switchFalse?.name).toBe('SaveEmailToPdf');
      expect(switchFalse?.type).toBe('SWITCH');
      expect(switchFalse?.items).toEqual([
        { text: 'Save Email to PDF', value: 'true', selected: false },
      ]);
      assertValidUiView(viewWithFalse);
    });

    it('resolves document type display names via injected displayNameResolver', async () => {
      const mockResolver = {
        getDisplayName: vi.fn().mockImplementation(async (key: string) => {
          if (key === 'communication-project') return 'Project Communication';
          return undefined;
        }),
      };

      const adapterWithResolver = new GmailWorkspaceAddonAdapter(mockResolver);
      const view = await adapterWithResolver.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        selectionState: {
          spaceTypes: [{ text: 'Projects', value: 'projects' }],
          spaces: [],
          documentTypes: [{ text: 'communication-project', value: 'communication-project' }],
        },
      });

      expect(mockResolver.getDisplayName).toHaveBeenCalledWith('communication-project');
      const docTypeWidget = view.sections[0].widgets[2].selectionInput;
      expect(docTypeWidget?.items?.[0].text).toBe('Project Communication');
      assertValidUiView(view);
    });

    it('populates previousAttachments and previousDriveUrl in onFileSourceChange action parameters', async () => {
      // Case 1: Derive from selected files in selectionState when formData.SelectAttachments is absent
      const viewFromSelection = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        formData: {
          InputDriveURL: 'https://drive.google.com/file/d/xyz',
        },
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice' }],
          fileSources: [
            { text: 'Email Attachments', value: 'Email Attachments', selected: true },
            { text: 'Google Drive URL', value: 'Google Drive URL', selected: false },
          ],
          files: [
            { text: 'att1.pdf', value: 'att-1', selected: true },
            { text: 'att2.pdf', value: 'att-2', selected: false },
            { text: 'att3.pdf', value: 'att-3', selected: true },
          ],
        },
      });

      const fileSection1 = viewFromSelection.sections.find((s) => s.header === 'File Selection');
      expect(fileSection1).toBeDefined();
      const dropdownWidget1 = fileSection1?.widgets[0].selectionInput;
      expect(dropdownWidget1?.name).toBe('SelectFileSource');
      expect(dropdownWidget1?.onChangeAction).toBeDefined();
      expect(dropdownWidget1?.onChangeAction?.action).toBe('onFileSourceChange');
      expect(dropdownWidget1?.onChangeAction?.parameters).toEqual({
        previousAttachments: JSON.stringify(['att-1', 'att-3']),
        previousDriveUrl: 'https://drive.google.com/file/d/xyz',
      });
      assertValidUiView(viewFromSelection);

      // Case 2: Derive from formData.SelectAttachments when present
      const viewFromFormData = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        formData: {
          SelectAttachments: ['att-2'],
        },
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice' }],
          fileSources: [
            { text: 'Email Attachments', value: 'Email Attachments', selected: true },
            { text: 'Google Drive URL', value: 'Google Drive URL', selected: false },
          ],
          files: [
            { text: 'att1.pdf', value: 'att-1', selected: true },
            { text: 'att2.pdf', value: 'att-2', selected: true },
          ],
        },
      });

      const fileSection2 = viewFromFormData.sections.find((s) => s.header === 'File Selection');
      const dropdownWidget2 = fileSection2?.widgets[0].selectionInput;
      expect(dropdownWidget2?.onChangeAction?.parameters).toEqual({
        previousAttachments: JSON.stringify(['att-2']),
        previousDriveUrl: '',
      });
      assertValidUiView(viewFromFormData);
    });

    it('attaches previousAttachments and previousDriveUrl to onSpaceTypeChange, onSpaceChange, onDocumentTypeChange, and onFormChange', async () => {
      const view = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        formData: {
          InputDriveURL: 'https://drive.google.com/test-url',
        },
        selectionState: {
          spaceTypes: [
            { text: 'Projects', value: 'projects', selected: true },
            { text: 'Clients', value: 'clients', selected: false },
          ],
          spaces: ['Active Projects'],
          documentTypes: [
            { text: 'Communication', value: 'communication-project', selected: true },
          ],
          fileSources: [
            { text: 'Email Attachments', value: 'Email Attachments', selected: true },
            { text: 'Google Drive URL', value: 'Google Drive URL', selected: false },
          ],
          files: [
            { text: 'part-1.pdf', value: 'part-1', selected: true },
            { text: 'part-2.pdf', value: 'part-2', selected: false },
          ],
        },
        documentSchema: {
          fields: [
            { key: 'contact', type: 'string' },
            { key: 'reactiveField', type: 'string' },
          ],
        },
        uiSchema: {
          fields: {
            reactiveField: { onChange: true },
          },
        },
        documentTypeKey: 'communication-project',
      });

      const expectedParams = {
        previousAttachments: JSON.stringify(['part-1']),
        previousDriveUrl: 'https://drive.google.com/test-url',
      };

      // 1. Document Type Selection Section
      const docTypeSection = view.sections.find((s) => s.header === 'Document Type');
      expect(docTypeSection).toBeDefined();

      // onSpaceTypeChange dropdown (SelectDocumentSpaceType)
      const spaceTypeWidget = docTypeSection?.widgets[0].selectionInput;
      expect(spaceTypeWidget?.name).toBe('SelectDocumentSpaceType');
      expect(spaceTypeWidget?.onChangeAction).toEqual({
        action: 'onSpaceTypeChange',
        parameters: expectedParams,
      });

      // onSpaceChange text input (SelectDocumentSpace_projects)
      const spaceWidget = docTypeSection?.widgets[1].textInput;
      expect(spaceWidget?.name).toBe('SelectDocumentSpace_projects');
      expect(spaceWidget?.onChangeAction).toEqual({
        action: 'onFormChange',
        parameters: expectedParams,
      });

      // onDocumentTypeChange dropdown (SelectDocumentType_projects)
      const docTypeWidget = docTypeSection?.widgets[2].selectionInput;
      expect(docTypeWidget?.name).toBe('SelectDocumentType_projects');
      expect(docTypeWidget?.onChangeAction).toEqual({
        action: 'onDocumentTypeChange',
        parameters: expectedParams,
      });

      // 2. File Selection Section: onFileSourceChange
      const fileSection = view.sections.find((s) => s.header === 'File Selection');
      const fileSourceDropdown = fileSection?.widgets[0].selectionInput;
      expect(fileSourceDropdown?.name).toBe('SelectFileSource');
      expect(fileSourceDropdown?.onChangeAction).toEqual({
        action: 'onFileSourceChange',
        parameters: expectedParams,
      });

      // 3. Document Info Section: onFormChange on reactiveField
      const infoSection = view.sections.find((s) => s.header === 'Document Data');
      expect(infoSection).toBeDefined();
      const reactiveFieldWidget = infoSection?.widgets.find(
        (w) => w.textInput?.name === 'reactiveField_communication-project'
      );
      expect(reactiveFieldWidget?.textInput?.onChangeAction).toEqual({
        action: 'onFormChange',
        parameters: expectedParams,
      });

      assertValidUiView(view);
    });

    it('renders SelectEmailMessage dropdown at widget index 0 when threadMessages are present in selectionState', async () => {
      const threadMessages = [
        { text: '(1) Alice | 261019', value: 'msg-1', selected: true },
        { text: '(2) Bob | 261019', value: 'msg-2', selected: false },
      ];

      const view = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        formData: {
          SelectEmailMessage: 'msg-1',
          SelectFileSource: 'Email Attachments',
          SaveEmailToPdf: false,
        },
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default' }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice' }],
          fileSources: [
            { text: 'Email Attachments', value: 'Email Attachments', selected: true },
            { text: 'Google Drive URL', value: 'Google Drive URL', selected: false },
          ],
          files: [
            { text: 'Invoice.pdf', value: 'att-1', selected: true },
          ],
          threadMessages,
        },
      });

      const fileSection = view.sections.find((s) => s.header === 'File Selection');
      expect(fileSection).toBeDefined();
      expect(fileSection?.widgets).toHaveLength(4);

      // Widget 0: SelectEmailMessage dropdown
      const emailDropdown = fileSection?.widgets[0].selectionInput;
      expect(emailDropdown?.name).toBe('SelectEmailMessage');
      expect(emailDropdown?.label).toBe('Email');
      expect(emailDropdown?.type).toBe('DROPDOWN');
      expect(emailDropdown?.items).toEqual(threadMessages);
      expect(emailDropdown?.onChangeAction?.action).toBe('onEmailMessageChange');
      expect(emailDropdown?.onChangeAction?.parameters?.previousMessageId).toBe('msg-1');

      // Widget 1: SelectFileSource dropdown
      const fileSourceDropdown = fileSection?.widgets[1].selectionInput;
      expect(fileSourceDropdown?.name).toBe('SelectFileSource');
      expect(fileSourceDropdown?.label).toBe('File Source');
      expect(fileSourceDropdown?.type).toBe('DROPDOWN');

      // Widget 2: SelectAttachments checkboxes
      const attachmentsWidget = fileSection?.widgets[2].selectionInput;
      expect(attachmentsWidget?.name).toBe('SelectAttachments');
      expect(attachmentsWidget?.type).toBe('CHECK_BOX');

      // Widget 3: SaveEmailToPdf switch
      const saveEmailSwitch = fileSection?.widgets[3].selectionInput;
      expect(saveEmailSwitch?.name).toBe('SaveEmailToPdf');
      expect(saveEmailSwitch?.type).toBe('SWITCH');

      assertValidUiView(view);
    });

    it('propagates empty previousAttachments ("[]") when all attachments are unchecked', async () => {
      const view = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default', selected: true }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice', selected: true }],
          fileSources: [
            { text: 'Email Attachments', value: 'Email Attachments', selected: true },
            { text: 'Google Drive URL', value: 'Google Drive URL', selected: false },
          ],
          files: [
            { text: 'att-1.pdf', value: 'att-1', selected: false },
            { text: 'att-2.pdf', value: 'att-2', selected: false },
          ],
        },
      });

      const fileSection = view.sections.find((s) => s.header === 'File Selection');
      const fileSourceDropdown = fileSection?.widgets[0].selectionInput;
      expect(fileSourceDropdown?.onChangeAction?.parameters).toEqual({
        previousAttachments: '[]',
        previousDriveUrl: '',
      });
      assertValidUiView(view);
    });

    it('configures InputDriveURL with onChangeAction: onFormChange with previousDriveUrl (Ticket #294)', async () => {
      const view = await gmailAdapter.composeView({
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        formData: {
          SelectFileSource: 'Google Drive URL',
          InputDriveURL: 'https://drive.google.com/file/d/test-drive-url/view',
        },
        selectionState: {
          spaceTypes: [{ text: 'Default', value: 'default', selected: true }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice', selected: true }],
          fileSources: [
            { text: 'Email Attachments', value: 'Email Attachments', selected: false },
            { text: 'Google Drive URL', value: 'Google Drive URL', selected: true },
          ],
          files: [],
        },
      });

      const fileSection = view.sections.find((s) => s.header === 'File Selection');
      const driveUrlWidget = fileSection?.widgets.find((w) => w.textInput?.name === 'InputDriveURL')?.textInput;
      expect(driveUrlWidget).toBeDefined();
      expect(driveUrlWidget?.onChangeAction).toEqual({
        action: 'onFormChange',
        parameters: {
          previousAttachments: '[]',
          previousDriveUrl: 'https://drive.google.com/file/d/test-drive-url/view',
        },
      });
      assertValidUiView(view);
    });

    it('ensures standard Drive WorkspaceAddonAdapter does NOT attach previousAttachments or previousDriveUrl', async () => {
      const driveAdapter = new WorkspaceAddonAdapter();
      const view = await driveAdapter.composeView({
        viewId: WORKSPACE_ADDON_VIEW_ID,
        selectionState: {
          spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
          spaces: [],
          documentTypes: [{ text: 'Invoice', value: 'invoice', selected: true }],
          files: [{ text: 'file1.pdf', value: 'f-1', selected: true }],
        },
        documentSchema: {
          fields: [{ key: 'notes', type: 'string' }],
        },
        uiSchema: {
          fields: {
            notes: { onChange: true },
          },
        },
        documentTypeKey: 'invoice',
      });

      const docTypeSection = view.sections.find((s) => s.header === 'Document Type');
      expect(docTypeSection?.widgets[0].selectionInput?.onChangeAction).toEqual({
        action: 'onSpaceTypeChange',
      });
      expect(docTypeSection?.widgets[1].textInput?.onChangeAction).toEqual({
        action: 'onFormChange',
      });
      expect(docTypeSection?.widgets[2].selectionInput?.onChangeAction).toEqual({
        action: 'onDocumentTypeChange',
      });

      const infoSection = view.sections.find((s) => s.header === 'Document Data');
      expect(infoSection?.widgets[0].textInput?.onChangeAction).toEqual({
        action: 'onFormChange',
      });
    });
  });

  describe('Document Log contextKeys, section placement, and Process Document gating', () => {
    const adapterEntries = [
      {
        label: 'WorkspaceAddonAdapter (Drive)',
        viewId: WORKSPACE_ADDON_VIEW_ID,
        createAdapter: () => new WorkspaceAddonAdapter(),
      },
      {
        label: 'GmailWorkspaceAddonAdapter (Gmail)',
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        createAdapter: () => new GmailWorkspaceAddonAdapter(),
      },
    ] as const;

    const buildBaseContext = (
      viewId: string,
      uiContext?: Record<string, unknown>
    ): UiViewAdapterContext => ({
      viewId,
      selectionState: {
        spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
        spaces: ['Harborview Hotel'],
        documentTypes: [{ text: 'Submittal', value: 'submittal-arch', selected: true }],
        files: [{ text: 'submittal.pdf', value: 'file-1', selected: true }],
      },
      documentTypeKey: 'submittal-arch',
      documentSchema: {
        fields: [{ key: 'title', type: 'string' }],
      },
      ...(uiContext !== undefined ? { uiContext } : {}),
    });

    const getProcessButton = (view: UiView) => {
      const dataSection = view.sections.find((s) => s.header === 'Document Data');
      const buttonListWidget = dataSection?.widgets.find((w) => w.buttonList !== undefined);
      return buttonListWidget?.buttonList?.buttons.find((b) => b.text === 'Process Document');
    };

    it.each(adapterEntries)('$label declares contextKeys equal to ["document-log"]', ({ createAdapter }) => {
      const instance = createAdapter();
      expect(instance.contextKeys).toEqual(['document-log']);
    });

    it.each(adapterEntries)(
      '$label omits Document Log section and keeps Process Document enabled when uiContext or uiContext["document-log"] is undefined',
      async ({ viewId, createAdapter }) => {
        const instance = createAdapter();

        for (const uiContext of [undefined, {}, { 'document-log': undefined }]) {
          const view = await instance.composeView(buildBaseContext(viewId, uiContext));
          assertValidUiView(view);

          const headers = view.sections.map((s) => s.header);
          expect(headers).not.toContain('Document Log');
          expect(headers.indexOf('Document Data')).toBe(headers.indexOf('File Selection') + 1);

          const processButton = getProcessButton(view);
          expect(PRIMARY_ACTION_BUTTON_COLOR).toBeDefined();
          expect(processButton).toEqual({
            text: 'Process Document',
            onClick:
              viewId === GMAIL_WORKSPACE_ADDON_VIEW_ID
                ? {
                    action: 'processDocument',
                    parameters: {
                      previousAttachments: JSON.stringify(['file-1']),
                      previousDriveUrl: '',
                    },
                  }
                : { action: 'processDocument' },
            color: PRIMARY_ACTION_BUTTON_COLOR,
          });
          expect('disabled' in (processButton ?? {})).toBe(false);
        }
      }
    );

    const statusCases: ReadonlyArray<{
      status: DocumentLogPanelContext['status'];
      panel: DocumentLogPanelContext;
      expectedDisabled: boolean;
    }> = [
      {
        status: 'missing_space',
        panel: { status: 'missing_space' },
        expectedDisabled: true,
      },
      {
        status: 'missing',
        panel: {
          status: 'missing',
          spaceName: 'Harborview Hotel',
          targetFolderPath: '1 Admin',
          targetFileName: 'Harborview Hotel Document Log',
        },
        expectedDisabled: true,
      },
      {
        status: 'discovery_error',
        panel: {
          status: 'discovery_error',
          discoveryErrorMessage: 'Drive lookup failed',
        },
        expectedDisabled: false,
      },
      {
        status: 'resolved',
        panel: {
          status: 'resolved',
          spaceName: 'Harborview Hotel',
          targetFolderPath: '1 Admin',
          activeCandidate: {
            name: 'Harborview Hotel Document Log',
            url: 'https://docs.google.com/spreadsheets/d/log-1/edit',
          },
        },
        expectedDisabled: false,
      },
    ];

    it.each(statusCases)(
      'renders Document Log section identically between File Selection and Document Data and gates Process Document for status: $status',
      async ({ panel, expectedDisabled }) => {
        const driveAdapter = new WorkspaceAddonAdapter();
        const gmailAdapter = new GmailWorkspaceAddonAdapter();

        const driveView = await driveAdapter.composeView(
          buildBaseContext(WORKSPACE_ADDON_VIEW_ID, { 'document-log': panel })
        );
        const gmailView = await gmailAdapter.composeView(
          buildBaseContext(GMAIL_WORKSPACE_ADDON_VIEW_ID, { 'document-log': panel })
        );

        assertValidUiView(driveView);
        assertValidUiView(gmailView);

        for (const view of [driveView, gmailView]) {
          const headers = view.sections.map((s) => s.header);
          const fileIdx = headers.indexOf('File Selection');
          const logIdx = headers.indexOf('Document Log');
          const dataIdx = headers.indexOf('Document Data');

          expect(fileIdx).toBeGreaterThanOrEqual(0);
          expect(logIdx).toBe(fileIdx + 1);
          expect(dataIdx).toBe(logIdx + 1);

          const processButton = getProcessButton(view);
          expect(processButton?.color).toEqual(PRIMARY_ACTION_BUTTON_COLOR);
          if (expectedDisabled) {
            expect(processButton?.disabled).toBe(true);
          } else {
            expect(processButton?.disabled).toBeUndefined();
            expect('disabled' in (processButton ?? {})).toBe(false);
          }
        }

        const driveLogSection = driveView.sections.find((s) => s.header === 'Document Log');
        const gmailLogSection = gmailView.sections.find((s) => s.header === 'Document Log');
        expect(driveLogSection).toBeDefined();
        expect(gmailLogSection).toBeDefined();

        if (panel.status === 'missing') {
          expect(driveLogSection?.widgets).toHaveLength(2);
          expect(gmailLogSection?.widgets).toHaveLength(2);
          expect(driveLogSection?.widgets[0]).toEqual(gmailLogSection?.widgets[0]);
          expect(driveLogSection?.widgets[1]).toEqual({
            buttonList: {
              buttons: [
                {
                  text: 'Copy Log',
                  color: PRIMARY_ACTION_BUTTON_COLOR,
                  onClick: {
                    action: 'copyDocumentLog',
                  },
                },
              ],
            },
          });
          expect(
            'parameters' in
              (driveLogSection?.widgets[1].buttonList?.buttons[0].onClick ?? {})
          ).toBe(false);

          expect(gmailLogSection?.widgets[1]).toEqual({
            buttonList: {
              buttons: [
                {
                  text: 'Copy Log',
                  color: PRIMARY_ACTION_BUTTON_COLOR,
                  onClick: {
                    action: 'copyDocumentLog',
                    parameters: {
                      previousAttachments: '["file-1"]',
                      previousDriveUrl: '',
                    },
                  },
                },
              ],
            },
          });
        } else {
          expect(driveLogSection).toEqual(gmailLogSection);
        }
      }
    );

    it('attaches previousSpaceId and previousSelectedLogId across all Drive and Gmail in-card actions (including SelectDocumentLog and extractGmailActionParameters) and omits them when absent', async () => {
      const ambiguousPanel: DocumentLogPanelContext = {
        status: 'ambiguous',
        spaceName: 'Harborview Hotel',
        candidateOptions: [
          { text: 'Harborview Document Log (1 Admin · 2026-10-19)', value: 'log-1', selected: false },
          { text: 'Harborview Document Log (6 Construction · 2026-10-12)', value: 'log-2', selected: true },
        ],
        activeCandidate: {
          name: 'Harborview Document Log',
          url: 'https://docs.google.com/spreadsheets/d/log-2/edit',
        },
      };

      // 1. Drive adapter with spaceId + non-blank SelectDocumentLog
      const driveAdapter = new WorkspaceAddonAdapter();
      const driveView = await driveAdapter.composeView({
        viewId: WORKSPACE_ADDON_VIEW_ID,
        spaceId: 'space-harbor',
        documentTypeKey: 'submittal-arch',
        formData: {
          SelectDocumentLog: 'log-2',
        },
        selectionState: {
          spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
          spaces: ['Harborview Hotel'],
          documentTypes: [{ text: 'Submittal Arch', value: 'submittal-arch', selected: true }],
          files: [{ text: 'submittal.pdf', value: 'file-1', selected: true }],
        },
        documentSchema: {
          fields: [{ key: 'section', type: 'string' }],
        },
        uiSchema: {
          fields: {
            section: { onChange: true },
          },
        },
        uiContext: { 'document-log': ambiguousPanel },
      });
      assertValidUiView(driveView);

      const expectedDriveParams = {
        previousSpaceId: 'space-harbor',
        previousSelectedLogId: 'log-2',
      };
      const driveDocType = driveView.sections.find((s) => s.header === 'Document Type');
      expect(driveDocType?.widgets[0].selectionInput?.onChangeAction).toEqual({
        action: 'onSpaceTypeChange',
        parameters: expectedDriveParams,
      });
      expect(driveDocType?.widgets[1].textInput?.onChangeAction).toEqual({
        action: 'onFormChange',
        parameters: expectedDriveParams,
      });
      expect(driveDocType?.widgets[2].selectionInput?.onChangeAction).toEqual({
        action: 'onDocumentTypeChange',
        parameters: expectedDriveParams,
      });

      const driveLogSec = driveView.sections.find((s) => s.header === 'Document Log');
      expect(driveLogSec?.widgets).toHaveLength(2);
      expect(driveLogSec?.widgets[0].selectionInput?.name).toBe('SelectDocumentLog');
      expect(driveLogSec?.widgets[0].selectionInput?.label).toBe('Document Log (2 found)');
      expect(driveLogSec?.widgets[0].selectionInput?.onChangeAction).toEqual({
        action: 'onFormChange',
        parameters: expectedDriveParams,
      });

      const driveDataSec = driveView.sections.find((s) => s.header === 'Document Data');
      expect(driveDataSec?.widgets[0].textInput?.onChangeAction).toEqual({
        action: 'onFormChange',
        parameters: expectedDriveParams,
      });
      const driveProcessBtn = getProcessButton(driveView);
      expect(driveProcessBtn?.disabled).toBeUndefined();
      expect(driveProcessBtn?.onClick).toEqual({
        action: 'processDocument',
        parameters: expectedDriveParams,
      });

      // 2. Drive adapter omits previousSpaceId / previousSelectedLogId when absent or blank
      const driveNoLogView = await driveAdapter.composeView({
        viewId: WORKSPACE_ADDON_VIEW_ID,
        spaceId: 'space-harbor',
        documentTypeKey: 'submittal-arch',
        formData: {
          SelectDocumentLog: '   ',
        },
        selectionState: {
          spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
          spaces: ['Harborview Hotel'],
          documentTypes: [{ text: 'Submittal Arch', value: 'submittal-arch', selected: true }],
          files: [{ text: 'submittal.pdf', value: 'file-1', selected: true }],
        },
        documentSchema: { fields: [{ key: 'section', type: 'string' }] },
      });
      const driveNoLogDocType = driveNoLogView.sections.find((s) => s.header === 'Document Type');
      expect(driveNoLogDocType?.widgets[2].selectionInput?.onChangeAction).toEqual({
        action: 'onDocumentTypeChange',
        parameters: { previousSpaceId: 'space-harbor' },
      });
      expect(getProcessButton(driveNoLogView)?.onClick).toEqual({
        action: 'processDocument',
        parameters: { previousSpaceId: 'space-harbor' },
      });

      // 3. Gmail adapter + extractGmailActionParameters includes previousSpaceId & previousSelectedLogId on all File Selection, Document Type, Document Log, Document Data, and Process Document actions
      const gmailCtx: UiViewAdapterContext = {
        viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
        spaceId: 'space-harbor',
        documentTypeKey: 'submittal-arch',
        formData: {
          SelectEmailMessage: 'msg-1',
          SelectFileSource: 'Google Drive URL',
          InputDriveURL: 'https://drive.google.com/file/d/abc/view',
          SelectDocumentLog: 'log-2',
        },
        selectionState: {
          spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
          spaces: ['Harborview Hotel'],
          documentTypes: [{ text: 'Submittal Arch', value: 'submittal-arch', selected: true }],
          fileSources: [
            { text: 'Email Attachments', value: 'Email Attachments', selected: false },
            { text: 'Google Drive URL', value: 'Google Drive URL', selected: true },
          ],
          files: [{ text: 'att-1.pdf', value: 'att-1', selected: true }],
          threadMessages: [{ text: '(1) Alice | 261019', value: 'msg-1', selected: true }],
        },
        documentSchema: { fields: [{ key: 'section', type: 'string' }] },
        uiSchema: { fields: { section: { onChange: true } } },
        uiContext: { 'document-log': ambiguousPanel },
      };

      const expectedGmailParams = {
        previousAttachments: JSON.stringify(['att-1']),
        previousDriveUrl: 'https://drive.google.com/file/d/abc/view',
        previousMessageId: 'msg-1',
        previousSpaceId: 'space-harbor',
        previousSelectedLogId: 'log-2',
      };
      expect(extractGmailActionParameters(gmailCtx)).toEqual(expectedGmailParams);

      // Omitted when spaceId is undefined and SelectDocumentLog is absent
      const { spaceId: _omittedSpaceId, ...gmailCtxWithoutSpace } = gmailCtx;
      void _omittedSpaceId;
      const gmailNoSpaceParams = extractGmailActionParameters({
        ...gmailCtxWithoutSpace,
        formData: {
          SelectEmailMessage: 'msg-1',
          InputDriveURL: '',
        },
      });
      expect(gmailNoSpaceParams).toEqual({
        previousAttachments: JSON.stringify(['att-1']),
        previousDriveUrl: '',
        previousMessageId: 'msg-1',
      });
      expect('previousSpaceId' in gmailNoSpaceParams).toBe(false);
      expect('previousSelectedLogId' in gmailNoSpaceParams).toBe(false);

      const gmailAdapter = new GmailWorkspaceAddonAdapter();
      const gmailView = await gmailAdapter.composeView(gmailCtx);
      assertValidUiView(gmailView);

      const gmailFileSec = gmailView.sections.find((s) => s.header === 'File Selection');
      expect(
        gmailFileSec?.widgets.find((w) => w.selectionInput?.name === 'SelectEmailMessage')
          ?.selectionInput?.onChangeAction
      ).toEqual({
        action: 'onEmailMessageChange',
        parameters: expectedGmailParams,
      });
      expect(
        gmailFileSec?.widgets.find((w) => w.selectionInput?.name === 'SelectFileSource')
          ?.selectionInput?.onChangeAction
      ).toEqual({
        action: 'onFileSourceChange',
        parameters: expectedGmailParams,
      });
      expect(
        gmailFileSec?.widgets.find((w) => w.textInput?.name === 'InputDriveURL')?.textInput
          ?.onChangeAction
      ).toEqual({
        action: 'onFormChange',
        parameters: expectedGmailParams,
      });

      const gmailLogSec = gmailView.sections.find((s) => s.header === 'Document Log');
      expect(gmailLogSec?.widgets[0].selectionInput?.name).toBe('SelectDocumentLog');
      expect(gmailLogSec?.widgets[0].selectionInput?.onChangeAction).toEqual({
        action: 'onFormChange',
        parameters: expectedGmailParams,
      });
      const gmailViewWithHistory = await gmailAdapter.composeView({
        ...gmailCtx,
        uiContext: {
          'document-log': {
            ...ambiguousPanel,
            readStatus: 'idle_incomplete_id',
            missingIdFields: ['Section', 'Number'],
          },
        },
      });
      const gmailLogSecWithHistory = gmailViewWithHistory.sections.find(
        (s) => s.header === 'Document Log'
      );
      const gmailCheckHistoryBtn = gmailLogSecWithHistory?.widgets.find(
        (w) => w.decoratedText?.button?.text === 'Check History'
      )?.decoratedText?.button;
      expect(gmailCheckHistoryBtn).toEqual({
        text: 'Check History',
        onClick: {
          action: 'onFormChange',
          parameters: expectedGmailParams,
        },
      });

      const driveMinimalView = await new WorkspaceAddonAdapter().composeView({
        viewId: WORKSPACE_ADDON_VIEW_ID,
        selectionState: {
          spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
          spaces: ['Harborview Hotel'],
          documentTypes: [{ text: 'Submittal Arch', value: 'submittal-arch', selected: true }],
          files: [{ text: 'submittal.pdf', value: 'file-1', selected: true }],
        },
        uiContext: {
          'document-log': {
            status: 'resolved',
            spaceName: 'Harborview Hotel',
            activeCandidate: {
              name: 'Harborview Hotel Document Log',
              url: 'https://docs.google.com/spreadsheets/d/log-1/edit',
            },
            readStatus: 'idle_incomplete_id',
            missingIdFields: ['Section', 'Number'],
          },
        },
      });
      const driveMinimalLogSec = driveMinimalView.sections.find((s) => s.header === 'Document Log');
      const driveCheckHistoryBtn = driveMinimalLogSec?.widgets.find(
        (w) => w.decoratedText?.button?.text === 'Check History'
      )?.decoratedText?.button;
      expect(driveCheckHistoryBtn).toEqual({
        text: 'Check History',
        onClick: { action: 'onFormChange' },
      });
      expect('parameters' in (driveCheckHistoryBtn?.onClick ?? {})).toBe(false);

      const gmailProcessBtn = getProcessButton(gmailView);
      expect(gmailProcessBtn?.disabled).toBeUndefined();
      expect(gmailProcessBtn?.onClick).toEqual({
        action: 'processDocument',
        parameters: expectedGmailParams,
      });
    });

    const readStatusGatingCases: ReadonlyArray<{
      label: string;
      panel: DocumentLogPanelContext;
      expectedLogWidgetCount: number;
    }> = [
      {
        label: 'resolved + readStatus: read_error',
        panel: {
          status: 'resolved',
          spaceName: 'Harborview Hotel',
          targetFolderPath: '1 Admin',
          activeCandidate: {
            name: 'Harborview Hotel Document Log',
            url: 'https://docs.google.com/spreadsheets/d/log-1/edit',
          },
          readStatus: 'read_error',
          idGroup: '071200-001',
          readErrorMessage: 'Sheet read timed out',
        },
        expectedLogWidgetCount: 2,
      },
      {
        label: 'resolved + readStatus: partial_hydration',
        panel: {
          status: 'resolved',
          spaceName: 'Harborview Hotel',
          targetFolderPath: '1 Admin',
          activeCandidate: {
            name: 'Harborview Hotel Document Log',
            url: 'https://docs.google.com/spreadsheets/d/log-1/edit',
          },
          readStatus: 'partial_hydration',
          idGroup: '071200-001',
          warningMessages: ['Skipped 1 malformed row'],
          entries: [
            {
              text: '<b>Approved</b> 260212 (ARC)',
              valid: true,
            },
          ],
        },
        expectedLogWidgetCount: 4,
      },
      {
        label: 'ambiguous + readStatus: partial_hydration',
        panel: {
          status: 'ambiguous',
          spaceName: 'Harborview Hotel',
          candidateOptions: [
            { text: 'Log A (1 Admin)', value: 'log-a', selected: true },
            { text: 'Log B (6 Construction)', value: 'log-b', selected: false },
          ],
          activeCandidate: {
            name: 'Log A',
            url: 'https://docs.google.com/spreadsheets/d/log-a/edit',
          },
          readStatus: 'partial_hydration',
          idGroup: '071200-001',
          warningMessages: ['Skipped 1 malformed row'],
          entries: [
            {
              text: '<b>Approved</b> 260212 (ARC)',
              valid: true,
            },
          ],
        },
        expectedLogWidgetCount: 5,
      },
    ];

    it.each(readStatusGatingCases)(
      'keeps Process Document enabled (disabled omitted) for $label in both Drive and Gmail adapters',
      async ({ panel, expectedLogWidgetCount }) => {
        const driveAdapter = new WorkspaceAddonAdapter();
        const gmailAdapter = new GmailWorkspaceAddonAdapter();

        const driveView = await driveAdapter.composeView(
          buildBaseContext(WORKSPACE_ADDON_VIEW_ID, { 'document-log': panel })
        );
        const gmailView = await gmailAdapter.composeView(
          buildBaseContext(GMAIL_WORKSPACE_ADDON_VIEW_ID, { 'document-log': panel })
        );

        assertValidUiView(driveView);
        assertValidUiView(gmailView);

        for (const view of [driveView, gmailView]) {
          const logSection = view.sections.find((s) => s.header === 'Document Log');
          expect(logSection).toBeDefined();
          expect(logSection?.widgets).toHaveLength(expectedLogWidgetCount);

          const processButton = getProcessButton(view);
          expect(processButton).toBeDefined();
          expect(processButton?.disabled).toBeUndefined();
          expect('disabled' in (processButton ?? {})).toBe(false);
        }
      }
    );

    it('enforces the hard 100-widget card cap guard end-to-end across Drive WorkspaceAddonAdapter and omits Document Log when fixedWidgetCount >= 100', async () => {
      const driveAdapter = new WorkspaceAddonAdapter();
      const activeUrl = 'https://docs.google.com/spreadsheets/d/log-1/edit';
      const panelWith21Entries: DocumentLogPanelContext = {
        status: 'resolved',
        spaceName: 'Harborview Hotel',
        targetFolderPath: '1 Admin',
        activeCandidate: {
          name: 'Harborview Hotel Document Log',
          url: activeUrl,
        },
        readStatus: 'ready',
        idGroup: '071200-001',
        entries: Array.from({ length: 21 }, (_, idx) => ({
          topLabel: `Submission ${21 - idx}`,
          text: `<b>Revise &amp; Resubmit</b> 2602${String(idx + 1).padStart(2, '0')} (ARC)`,
          bottomLabel: `Row ${idx + 1}`,
          fileUri: `https://drive.google.com/file/d/entry-${idx + 1}/view`,
          valid: true,
        })),
      };

      // Fixed widgets: Document Type (3) + File Selection (1) + Document Data (72 fields + 1 Process Document button = 73) + Admin (1) = 78
      const viewAtCap = await driveAdapter.composeView({
        ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, { 'document-log': panelWith21Entries }),
        documentSchema: {
          fields: Array.from({ length: 72 }, (_, i) => ({
            key: `field${i + 1}`,
            type: 'string',
          })),
        },
      });
      assertValidUiView(viewAtCap);

      const totalWidgets = viewAtCap.sections.reduce((sum, s) => sum + s.widgets.length, 0);
      expect(totalWidgets).toBe(100);

      const logSection = viewAtCap.sections.find((s) => s.header === 'Document Log');
      expect(logSection).toBeDefined();
      expect(logSection?.widgets).toHaveLength(22);
      expect(logSection?.collapsible).toBe(true);
      expect(logSection?.uncollapsibleWidgetsCount).toBe(2);
      expect(logSection?.widgets[21].decoratedText).toEqual({
        text: 'Showing 19 of 21 entries',
        wrapText: true,
        button: {
          text: 'Open Log',
          onClick: {
            openLink: {
              url: activeUrl,
              openAs: 'FULL_SIZE',
            },
          },
        },
      });

      // When fixedWidgetCount >= 100 (94 fields -> 3 + 1 + 95 + 1 = 100), Document Log is omitted cleanly
      const viewOverFixedCap = await driveAdapter.composeView({
        ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, { 'document-log': panelWith21Entries }),
        documentSchema: {
          fields: Array.from({ length: 94 }, (_, i) => ({
            key: `field${i + 1}`,
            type: 'string',
          })),
        },
      });
      assertValidUiView(viewOverFixedCap);
      expect(viewOverFixedCap.sections.map((s) => s.header)).not.toContain('Document Log');
    });

    describe('Ticket #353 Seam 2 composer budget & section-order boundaries', () => {
      const activeLogUrl = 'https://docs.google.com/spreadsheets/d/log-1/edit';

      const buildStringFields = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
          key: `field${i + 1}`,
          type: 'string' as const,
        }));

      const buildHistoryEntries = (count: number) =>
        Array.from({ length: count }, (_, idx) => ({
          topLabel: `Submission ${count - idx}`,
          text: `<b>Revise &amp; Resubmit</b> 2602${String(idx + 1).padStart(2, '0')} (ARC)`,
          bottomLabel: `Row ${idx + 1}`,
          fileUri: `https://drive.google.com/file/d/entry-${idx + 1}/view`,
          valid: true,
        }));

      const buildResolvedReadyPanel = (entryCount: number): DocumentLogPanelContext => ({
        status: 'resolved',
        spaceName: 'Harborview Hotel',
        targetFolderPath: '1 Admin',
        activeCandidate: {
          name: 'Harborview Hotel Document Log',
          url: activeLogUrl,
        },
        readStatus: 'ready',
        idGroup: '071200-001',
        entries: buildHistoryEntries(entryCount),
      });

      const buildAmbiguousPartialPanel = (entryCount: number): DocumentLogPanelContext => ({
        status: 'ambiguous',
        spaceName: 'Harborview Hotel',
        candidateOptions: [
          { text: 'Log A (1 Admin)', value: 'log-a', selected: true },
          { text: 'Log B (6 Construction)', value: 'log-b', selected: false },
        ],
        activeCandidate: {
          name: 'Log A',
          url: activeLogUrl,
        },
        readStatus: 'partial_hydration',
        idGroup: '071200-001',
        warningMessages: ['Skipped 1 malformed row'],
        entries: buildHistoryEntries(entryCount),
      });

      const countTotalWidgets = (view: UiView): number =>
        view.sections.reduce((sum, section) => sum + section.widgets.length, 0);

      it('accounts for Drive fixed widgets (Status + Document Type + File Selection + Document Data + Admin = 78) and preserves section order at 21 and 20 entries', async () => {
        const driveAdapter = new WorkspaceAddonAdapter();

        // Fixed: Status (2) + Document Type (3) + File Selection (1) + Document Data (70 fields + 1 Process = 71) + Admin (1) = 78 -> maxWidgets = 22
        const viewWith21Entries = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildResolvedReadyPanel(21),
          }),
          statusMessages: ['Folder "Communications" was not found.'],
          validationErrors: ['Document title is required'],
          documentSchema: { fields: buildStringFields(70) },
        });
        assertValidUiView(viewWith21Entries);

        expect(viewWith21Entries.sections.map((s) => s.header)).toEqual([
          undefined,
          'Document Type',
          'File Selection',
          'Document Log',
          'Document Data',
          'Admin',
        ]);
        expect(viewWith21Entries.sections[0].widgets).toHaveLength(2);
        expect(viewWith21Entries.sections[1].widgets).toHaveLength(3);
        expect(viewWith21Entries.sections[2].widgets).toHaveLength(1);
        expect(viewWith21Entries.sections[4].widgets).toHaveLength(71);
        expect(viewWith21Entries.sections[5].widgets).toHaveLength(1);
        expect(countTotalWidgets(viewWith21Entries)).toBe(100);

        const logWith21 = viewWith21Entries.sections[3];
        expect(logWith21.widgets).toHaveLength(22);
        expect(logWith21.collapsible).toBe(true);
        expect(logWith21.uncollapsibleWidgetsCount).toBe(2);
        expect(logWith21.widgets[21].decoratedText).toEqual({
          text: 'Showing 19 of 21 entries',
          wrapText: true,
          button: {
            text: 'Open Log',
            onClick: {
              openLink: {
                url: activeLogUrl,
                openAs: 'FULL_SIZE',
              },
            },
          },
        });
        expect(getProcessButton(viewWith21Entries)?.disabled).toBeUndefined();

        // Exact fit: 20 entries -> 20 rows + NO overflow notice, totalWidgets === 100
        const viewWith20Entries = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildResolvedReadyPanel(20),
          }),
          statusMessages: ['Folder "Communications" was not found.'],
          validationErrors: ['Document title is required'],
          documentSchema: { fields: buildStringFields(70) },
        });
        assertValidUiView(viewWith20Entries);

        expect(viewWith20Entries.sections.map((s) => s.header)).toEqual([
          undefined,
          'Document Type',
          'File Selection',
          'Document Log',
          'Document Data',
          'Admin',
        ]);
        expect(countTotalWidgets(viewWith20Entries)).toBe(100);

        const logWith20 = viewWith20Entries.sections[3];
        expect(logWith20.widgets).toHaveLength(22);
        expect(logWith20.collapsible).toBe(true);
        expect(logWith20.uncollapsibleWidgetsCount).toBe(2);
        expect(logWith20.widgets[21].decoratedText?.text).toBe('<b>Revise &amp; Resubmit</b> 260220 (ARC)');
        expect(logWith20.widgets.some((w) => w.decoratedText?.text?.startsWith('Showing '))).toBe(false);
      });

      it('accounts for Gmail fixed widgets including 4-widget File Selection (fixedWidgetCount = 78 and 100) and preserves section order', async () => {
        const gmailAdapter = new GmailWorkspaceAddonAdapter();
        const gmailSelectionState = {
          spaceTypes: [{ text: 'Projects', value: 'projects', selected: true }],
          spaces: ['Harborview Hotel'],
          documentTypes: [{ text: 'Submittal', value: 'submittal-arch', selected: true }],
          threadMessages: [{ text: '(1) Alice | 261019', value: 'msg-1', selected: true }],
          fileSources: [
            { text: 'Email Attachments', value: 'Email Attachments', selected: true },
            { text: 'Google Drive URL', value: 'Google Drive URL', selected: false },
          ],
          files: [{ text: 'submittal.pdf', value: 'file-1', selected: true }],
        };

        // Fixed: Status (1) + Document Type (3) + File Selection (4) + Document Data (68 fields + 1 Process = 69) + Admin (1) = 78 -> maxWidgets = 22
        const viewAtCap = await gmailAdapter.composeView({
          viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
          documentTypeKey: 'submittal-arch',
          statusMessages: ['Verify attachment selection before submitting.'],
          selectionState: gmailSelectionState,
          documentSchema: { fields: buildStringFields(68) },
          uiContext: { 'document-log': buildResolvedReadyPanel(21) },
        });
        assertValidUiView(viewAtCap);

        expect(viewAtCap.sections.map((s) => s.header)).toEqual([
          undefined,
          'Document Type',
          'File Selection',
          'Document Log',
          'Document Data',
          'Admin',
        ]);
        expect(viewAtCap.sections[0].widgets).toHaveLength(1);
        expect(viewAtCap.sections[1].widgets).toHaveLength(3);
        expect(viewAtCap.sections[2].widgets).toHaveLength(4);
        expect(viewAtCap.sections[4].widgets).toHaveLength(69);
        expect(viewAtCap.sections[5].widgets).toHaveLength(1);
        expect(countTotalWidgets(viewAtCap)).toBe(100);

        const logAtCap = viewAtCap.sections[3];
        expect(logAtCap.widgets).toHaveLength(22);
        expect(logAtCap.collapsible).toBe(true);
        expect(logAtCap.uncollapsibleWidgetsCount).toBe(2);
        expect(logAtCap.widgets[21].decoratedText?.text).toBe('Showing 19 of 21 entries');

        // Fixed = 100 (Status 1 + DocType 3 + FileSelection 4 + Document Data (90 fields + 1 Process = 91) + Admin 1 = 100) -> Document Log omitted
        const viewAtFixed100 = await gmailAdapter.composeView({
          viewId: GMAIL_WORKSPACE_ADDON_VIEW_ID,
          documentTypeKey: 'submittal-arch',
          statusMessages: ['Verify attachment selection before submitting.'],
          selectionState: gmailSelectionState,
          documentSchema: { fields: buildStringFields(90) },
          uiContext: { 'document-log': buildResolvedReadyPanel(21) },
        });
        assertValidUiView(viewAtFixed100);

        expect(viewAtFixed100.sections.map((s) => s.header)).toEqual([
          undefined,
          'Document Type',
          'File Selection',
          'Document Data',
          'Admin',
        ]);
        expect(viewAtFixed100.sections[3].widgets).toHaveLength(91);
        expect(viewAtFixed100.sections[4].widgets).toHaveLength(1);
        expect(countTotalWidgets(viewAtFixed100)).toBe(100);
      });

      it('caps ample-budget history at 20 rows + 1 overflow notice for 25 entries', async () => {
        const driveAdapter = new WorkspaceAddonAdapter();

        // Fixed: DocType (3) + FileSelection (1) + Document Data (5 fields + 1 Process = 6) + Admin (1) = 11
        const view = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildResolvedReadyPanel(25),
          }),
          documentSchema: { fields: buildStringFields(5) },
        });
        assertValidUiView(view);

        const logSection = view.sections.find((s) => s.header === 'Document Log');
        expect(logSection).toBeDefined();
        expect(logSection?.widgets).toHaveLength(23);
        expect(logSection?.collapsible).toBe(true);
        expect(logSection?.uncollapsibleWidgetsCount).toBe(2);
        expect(logSection?.widgets[22].decoratedText).toEqual({
          text: 'Showing 20 of 25 entries',
          wrapText: true,
          button: {
            text: 'Open Log',
            onClick: {
              openLink: {
                url: activeLogUrl,
                openAs: 'FULL_SIZE',
              },
            },
          },
        });
        expect(countTotalWidgets(view)).toBe(34);
      });

      it('handles rawBudget === 1 (0 rows + overflow notice, non-collapsible) and rawBudget === 0 (active + Check History widgets, no overflow)', async () => {
        const driveAdapter = new WorkspaceAddonAdapter();

        // rawBudget === 1: Fixed = 3 + 1 + (91 + 1) + 1 = 97 -> maxWidgets = 3 -> logFixedWidgets = 2, rawBudget = 1
        const viewRawBudget1 = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildResolvedReadyPanel(5),
          }),
          documentSchema: { fields: buildStringFields(91) },
        });
        assertValidUiView(viewRawBudget1);

        const logBudget1 = viewRawBudget1.sections.find((s) => s.header === 'Document Log');
        expect(logBudget1).toBeDefined();
        expect(logBudget1?.widgets).toHaveLength(3);
        expect('collapsible' in (logBudget1 ?? {})).toBe(false);
        expect('uncollapsibleWidgetsCount' in (logBudget1 ?? {})).toBe(false);
        expect(logBudget1?.widgets[2].decoratedText).toEqual({
          text: 'Showing 0 of 5 entries',
          wrapText: true,
          button: {
            text: 'Open Log',
            onClick: {
              openLink: {
                url: activeLogUrl,
                openAs: 'FULL_SIZE',
              },
            },
          },
        });
        expect(countTotalWidgets(viewRawBudget1)).toBe(100);

        // rawBudget === 0: Fixed = 3 + 1 + (92 + 1) + 1 = 98 -> maxWidgets = 2 -> logFixedWidgets = 2, rawBudget = 0
        const viewRawBudget0 = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildResolvedReadyPanel(5),
          }),
          documentSchema: { fields: buildStringFields(92) },
        });
        assertValidUiView(viewRawBudget0);

        const logBudget0 = viewRawBudget0.sections.find((s) => s.header === 'Document Log');
        expect(logBudget0).toBeDefined();
        expect(logBudget0?.widgets).toHaveLength(2);
        expect('collapsible' in (logBudget0 ?? {})).toBe(false);
        expect('uncollapsibleWidgetsCount' in (logBudget0 ?? {})).toBe(false);
        expect(logBudget0?.widgets[0].decoratedText?.text).toBe('<b>Harborview Hotel Document Log</b>');
        expect(logBudget0?.widgets[1].decoratedText?.button?.text).toBe('Check History');
        expect(countTotalWidgets(viewRawBudget0)).toBe(100);
      });

      it('omits Document Log cleanly when maxWidgets < 0 (fixedWidgetCount = 101) without empty widgets violation', async () => {
        const driveAdapter = new WorkspaceAddonAdapter();

        // Fixed = Status (1) + DocType (3) + FileSelection (1) + Document Data (94 fields + 1 Process = 95) + Admin (1) = 101 -> maxWidgets = -1
        const view = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildResolvedReadyPanel(5),
          }),
          statusMessages: ['Status notice'],
          documentSchema: { fields: buildStringFields(94) },
        });
        assertValidUiView(view);

        expect(view.sections.map((s) => s.header)).toEqual([
          undefined,
          'Document Type',
          'File Selection',
          'Document Data',
          'Admin',
        ]);
        expect(view.sections.every((s) => s.widgets.length > 0)).toBe(true);
        expect(view.sections[3].widgets).toHaveLength(95);
        expect(view.sections[4].widgets).toHaveLength(1);
      });

      it('clamps Document Log when maxWidgets < logFixedWidgets for ambiguous+partial_hydration (maxWidgets 2 and 1) and missing (maxWidgets 1)', async () => {
        const driveAdapter = new WorkspaceAddonAdapter();

        // ambiguous + partial_hydration (logFixedWidgets = 3) at fixedWidgetCount = 98 (92 fields) -> maxWidgets = 2
        const ambiguousMax2 = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildAmbiguousPartialPanel(5),
          }),
          documentSchema: { fields: buildStringFields(92) },
        });
        assertValidUiView(ambiguousMax2);

        const logMax2 = ambiguousMax2.sections.find((s) => s.header === 'Document Log');
        expect(logMax2?.widgets).toHaveLength(2);
        expect(logMax2?.widgets[0].selectionInput?.name).toBe('SelectDocumentLog');
        expect(logMax2?.widgets[1].decoratedText?.text).toBe('<b>Log A</b>');
        expect('collapsible' in (logMax2 ?? {})).toBe(false);
        expect('uncollapsibleWidgetsCount' in (logMax2 ?? {})).toBe(false);
        expect(countTotalWidgets(ambiguousMax2)).toBe(100);

        // ambiguous + partial_hydration at fixedWidgetCount = 99 (93 fields) -> maxWidgets = 1
        const ambiguousMax1 = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildAmbiguousPartialPanel(5),
          }),
          documentSchema: { fields: buildStringFields(93) },
        });
        assertValidUiView(ambiguousMax1);

        const logMax1 = ambiguousMax1.sections.find((s) => s.header === 'Document Log');
        expect(logMax1?.widgets).toHaveLength(1);
        expect(logMax1?.widgets[0].selectionInput?.name).toBe('SelectDocumentLog');
        expect('collapsible' in (logMax1 ?? {})).toBe(false);
        expect('uncollapsibleWidgetsCount' in (logMax1 ?? {})).toBe(false);
        expect(countTotalWidgets(ambiguousMax1)).toBe(100);

        // missing (2 widgets) at fixedWidgetCount = 99 (93 fields) -> maxWidgets = 1, Process Document stays disabled
        const missingMax1 = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': {
              status: 'missing',
              spaceName: 'Harborview Hotel',
              targetFolderPath: '1 Admin',
              targetFileName: 'Harborview Hotel Document Log',
            },
          }),
          documentSchema: { fields: buildStringFields(93) },
        });
        assertValidUiView(missingMax1);

        const missingLog = missingMax1.sections.find((s) => s.header === 'Document Log');
        expect(missingLog?.widgets).toHaveLength(1);
        expect(missingLog?.widgets[0].decoratedText?.topLabel).toBe(
          'No Document Log in Harborview Hotel'
        );
        expect(missingLog?.widgets[0].decoratedText?.text).toBe(
          'Create <b>Harborview Hotel Document Log</b> in <b>Harborview Hotel</b>'
        );
        expect('collapsible' in (missingLog ?? {})).toBe(false);
        expect('uncollapsibleWidgetsCount' in (missingLog ?? {})).toBe(false);
        expect(countTotalWidgets(missingMax1)).toBe(100);
        expect(getProcessButton(missingMax1)?.disabled).toBe(true);

        // missing (2 widgets) at fixedWidgetCount = 98 (92 fields) -> maxWidgets = 2, Copy Log retained & Process Document stays disabled
        const missingMax2 = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': {
              status: 'missing',
              spaceName: 'Harborview Hotel',
              targetFolderPath: '1 Admin',
              targetFileName: 'Harborview Hotel Document Log',
            },
          }),
          documentSchema: { fields: buildStringFields(92) },
        });
        assertValidUiView(missingMax2);

        const missingLog2 = missingMax2.sections.find((s) => s.header === 'Document Log');
        expect(missingLog2?.widgets).toHaveLength(2);
        expect(missingLog2?.widgets[0].decoratedText).toBeDefined();
        expect(missingLog2?.widgets[1].buttonList?.buttons[0].text).toBe('Copy Log');
        expect(countTotalWidgets(missingMax2)).toBe(100);
        expect(getProcessButton(missingMax2)?.disabled).toBe(true);
      });

      it('enforces ambiguous + partial_hydration overflow with uncollapsibleWidgetsCount: 4 at exact 100-widget cap and ample budget', async () => {
        const driveAdapter = new WorkspaceAddonAdapter();

        // Exact 100-widget cap: Fixed = 3 + 1 + (70 fields + 1 Process = 71) + 1 = 76 -> maxWidgets = 24, logFixedWidgets = 4, rawBudget = 20
        const viewAtCap = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildAmbiguousPartialPanel(21),
          }),
          documentSchema: { fields: buildStringFields(70) },
        });
        assertValidUiView(viewAtCap);

        const logAtCap = viewAtCap.sections.find((s) => s.header === 'Document Log');
        expect(logAtCap?.widgets).toHaveLength(24);
        expect(logAtCap?.collapsible).toBe(true);
        expect(logAtCap?.uncollapsibleWidgetsCount).toBe(4);
        expect(logAtCap?.widgets[23].decoratedText).toEqual({
          text: 'Showing 19 of 21 entries',
          wrapText: true,
          button: {
            text: 'Open Log',
            onClick: {
              openLink: {
                url: activeLogUrl,
                openAs: 'FULL_SIZE',
              },
            },
          },
        });
        expect(countTotalWidgets(viewAtCap)).toBe(100);

        // Ample budget (5 fields -> fixedWidgetCount = 11) with 25 entries -> 4 fixed + 20 rows + 1 overflow = 25 widgets
        const viewAmple = await driveAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildAmbiguousPartialPanel(25),
          }),
          documentSchema: { fields: buildStringFields(5) },
        });
        assertValidUiView(viewAmple);

        const logAmple = viewAmple.sections.find((s) => s.header === 'Document Log');
        expect(logAmple?.widgets).toHaveLength(25);
        expect(logAmple?.collapsible).toBe(true);
        expect(logAmple?.uncollapsibleWidgetsCount).toBe(4);
        expect(logAmple?.widgets[24].decoratedText?.text).toBe('Showing 20 of 25 entries');
        expect(countTotalWidgets(viewAmple)).toBe(36);
      });

      it('enforces the 100-widget cap identically on the async displayNameResolver path (resolveAndBuildView)', async () => {
        const resolverAdapter = new WorkspaceAddonAdapter({
          getDisplayName: async (key: string) =>
            key === 'submittal-arch' ? 'Submittal Architectural (Resolved)' : undefined,
        });

        // Fixed = Document Type (3) + File Selection (1) + Document Data (72 fields + 1 Process = 73) + Admin (1) = 78 -> maxWidgets = 22
        const view = await resolverAdapter.composeView({
          ...buildBaseContext(WORKSPACE_ADDON_VIEW_ID, {
            'document-log': buildResolvedReadyPanel(21),
          }),
          documentSchema: { fields: buildStringFields(72) },
        });
        assertValidUiView(view);

        const docTypeSection = view.sections.find((s) => s.header === 'Document Type');
        expect(docTypeSection?.widgets[2].selectionInput?.items).toEqual([
          { text: 'Submittal Architectural (Resolved)', value: 'submittal-arch', selected: true },
        ]);

        const logSection = view.sections.find((s) => s.header === 'Document Log');
        expect(logSection?.widgets).toHaveLength(22);
        expect(logSection?.collapsible).toBe(true);
        expect(logSection?.uncollapsibleWidgetsCount).toBe(2);
        expect(logSection?.widgets[21].decoratedText).toEqual({
          text: 'Showing 19 of 21 entries',
          wrapText: true,
          button: {
            text: 'Open Log',
            onClick: {
              openLink: {
                url: activeLogUrl,
                openAs: 'FULL_SIZE',
              },
            },
          },
        });
        expect(countTotalWidgets(view)).toBe(100);
      });
    });
  });
});


