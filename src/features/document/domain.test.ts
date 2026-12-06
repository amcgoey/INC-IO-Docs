import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { Type, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import {
  DocumentService,
  DocumentModel,
  DocumentSpaceModel,
  DocumentTypeSchema,
  DocumentFieldOptionType,
  DocumentFieldType,
  LinkedFieldSchema,
  DocumentSchemaType,
  DocumentSchemaOptionTupleType,
  OptionSourceSchema,
  DocumentIdentitySchemaType,
  CalculatedFieldType,
  SystemContextSchema,
  UiEventRuleType,
  WorkflowType,
  DocumentWorkflowConfigType,
  StorageContextConfigType,
  ActivityType,
  ActivityOutputType,
  FileLocatorType,
  SourceFileSchema,
  formatValidationErrors,
  validateManifestTemplates,
  walkTemplates,
  buildDocumentTypeSchema,
  buildFieldSchema,
  formatEmailPdfFileName,
  isFolderOnlyPlaceholderFileLocator,
  findPrimaryFiledFile,
  type Activity,
  type ActivityExecutionContext,
  type ActivityOutput,
  type FileLocator,
  type SourceFile,
  type Document,
  type DocumentType,
  type StorageContextConfig,
} from './domain';
import {
  DriveServiceError,
  AmbiguousPathSpecError,
  AmbiguousFileError,
  FileNotFoundError,
  FormDocumentFieldOptionType,
  FormDocumentFieldType,
  type ActivityDispatcherPort,
  type ActivityHandler,
  type DocumentSchemaRegistryPort,
  type CompiledSchemaRegistryPort,
  type TemplateEvaluationContext,
  type TemplateEvaluatorPort,
  type DocumentDynamicValidationPort,
  type DynamicValidationMessageFormatter,
  type DocumentOptionTablePort,
  type TemplateRegistryPort,
  type DocumentOptionTableResolution,
  type DriveServicePort,
} from './ports';
import { HandlebarsAdapter } from '../../infrastructure/template-engine/handlebars-adapter';
import { PdfProcessor } from '../../infrastructure/pdf/pdf-processor';
import { PdfEncryptionError } from '../../infrastructure/pdf/errors';
import { createAnonymizedSubmittalCoverSheetPdf } from '../../../test/fixtures/submittal-cover-sheet.fixture';
import { ActivityEngine } from './adapters/activity-engine';
import { DriveActivityHandler } from './adapters/drive-activity-handler';
import { DocumentContentEditorAdapter } from './adapters/document-content-editor.adapter';
import { DocumentContentActivityHandler } from './adapters/document-content-activity-handler';
import { EnvTemplateRegistryAdapter } from './adapters/env-template-registry.adapter';
import { CompiledSchemaRegistry } from './adapters/compiled-schema-registry';



describe('Document domain', () => {
  const mockRegistry: DocumentSchemaRegistryPort = {
    loadAll: vi.fn().mockResolvedValue([]),
  };

  const createCustomRegistry = (types: DocumentType[] = []): DocumentSchemaRegistryPort => ({
    loadAll: vi.fn().mockResolvedValue(types),
  });

  const defaultEvaluator: TemplateEvaluatorPort = {
    validate: vi.fn().mockReturnValue(true),
    evaluate: vi.fn().mockImplementation((template: string) => template),
  };

  const createMockCompiledRegistry = (
    registry?: DocumentSchemaRegistryPort
  ): CompiledSchemaRegistryPort => {
    const compiledMap = new Map<string, { Check: (data: unknown) => boolean; Schema: () => TSchema }>();
    return {
      initialize: vi.fn().mockImplementation(async () => {
        if (registry) {
          const types = await registry.loadAll();
          for (const t of types) {
            const schema = buildDocumentTypeSchema(t);
            const compiled = TypeCompiler.Compile(schema);
            compiledMap.set(t.key, compiled);
          }
        }
      }),
      get: vi.fn().mockImplementation((key: string) => {
        return (
          compiledMap.get(key) ?? {
            Check: () => true,
            Schema: () => Type.Object({}),
          }
        );
      }),
    };
  };

  const createDocumentService = (
    dispatcher: ActivityDispatcherPort,
    registry: DocumentSchemaRegistryPort,
    evaluator: TemplateEvaluatorPort,
    compiledRegistry?: CompiledSchemaRegistryPort,
    dynamicValidator?: DocumentDynamicValidationPort,
    validationMessageFormatter?: DynamicValidationMessageFormatter,
    selectedLogId?: string,
    optionTablePort?: DocumentOptionTablePort,
    templateRegistry?: TemplateRegistryPort
  ): DocumentService =>
    new DocumentService(
      dispatcher,
      registry,
      evaluator,
      compiledRegistry ?? createMockCompiledRegistry(registry),
      dynamicValidator,
      validationMessageFormatter,
      selectedLogId,
      undefined,
      optionTablePort,
      templateRegistry
    );

  const mockSubmittalTemplateRegistry: TemplateRegistryPort = {
    resolveTemplate: vi.fn().mockImplementation(async (templateKey: string) => ({
      templateKey,
      fileId: `mock-template-${templateKey}`,
    })),
  };

  it('should export DocumentModel schema', () => {
    expect(DocumentModel).toBeDefined();
  });

  it('should export DocumentSpaceModel schema', () => {
    expect(DocumentSpaceModel).toBeDefined();
  });

  it('validates DocumentModel with optional space property', () => {
    const docWithSpace: Document = {
      type: 'invoice',
      data: { total: 100 },
      space: {
        id: 'space-123',
        typeId: 'project',
        name: 'Apollo Project',
        abstractStorageId: 'drive-folder-456',
      },
    };
    expect(Value.Check(DocumentModel, docWithSpace)).toBe(true);

    const docWithoutSpace: Document = {
      type: 'invoice',
      data: { total: 100 },
    };
    expect(Value.Check(DocumentModel, docWithoutSpace)).toBe(true);
  });

  it('validates DocumentModel with optional calculated dictionary', () => {
    const docWithCalculated: Document = {
      type: 'submittal-arch',
      data: { number: '123' },
      calculated: { number: '00123', fileName: 'Submittal_00123.pdf' },
    };
    expect(Value.Check(DocumentModel, docWithCalculated)).toBe(true);

    const docWithoutCalculated: Document = {
      type: 'submittal-arch',
      data: { number: '123' },
    };
    expect(Value.Check(DocumentModel, docWithoutCalculated)).toBe(true);
  });

  it('validates DocumentModel with optional sourceFiles array', () => {
    const docWithSourceFiles = {
      type: 'submittal-arch',
      data: { number: '123' },
      sourceFiles: [{ id: 'file-1', origin: 'drive', name: 'Submittal.pdf', mimeType: 'application/pdf' }],
    };
    expect(Value.Check(DocumentModel, docWithSourceFiles)).toBe(true);
    expect(
      Value.Check(DocumentModel, {
        type: 'submittal-arch',
        data: { number: '123' },
        sourceFiles: [{ name: 'missing-id.pdf' }],
      })
    ).toBe(false);
  });

  it('rejects DocumentModel when space property is malformed', () => {
    const invalidSpaceDoc = {
      type: 'invoice',
      data: { total: 100 },
      space: {
        id: '', // minLength: 1
        typeId: 'project',
        name: 'Apollo Project',
      },
    };
    expect(Value.Check(DocumentModel, invalidSpaceDoc)).toBe(false);

    const invalidSpaceTypeDoc = {
      type: 'invoice',
      data: { total: 100 },
      space: 'not-an-object',
    };
    expect(Value.Check(DocumentModel, invalidSpaceTypeDoc)).toBe(false);
  });

  it('should export ActivityType schema with optional validated id', () => {
    expect(ActivityType).toBeDefined();
    expect(Value.Check(ActivityType, { type: 'MOVE_FILE', payload: {} })).toBe(true);
    expect(Value.Check(ActivityType, { id: 'move_step-1', type: 'MOVE_FILE', payload: {} })).toBe(true);
    expect(Value.Check(ActivityType, { id: '_init', type: 'MOVE_FILE', payload: {} })).toBe(true);

    expect(Value.Check(ActivityType, { id: '', type: 'MOVE_FILE', payload: {} })).toBe(false);
    expect(Value.Check(ActivityType, { id: '1step', type: 'MOVE_FILE', payload: {} })).toBe(false);
    expect(Value.Check(ActivityType, { id: '-step', type: 'MOVE_FILE', payload: {} })).toBe(false);
    expect(Value.Check(ActivityType, { id: 'step.one', type: 'MOVE_FILE', payload: {} })).toBe(false);
    expect(Value.Check(ActivityType, { id: 'step one', type: 'MOVE_FILE', payload: {} })).toBe(false);
  });

  it('should export FileLocatorType schema and validate valid and invalid file locators', () => {
    expect(FileLocatorType).toBeDefined();

    const fullFileLocator: FileLocator = {
      id: 'file-123',
      name: 'Report.pdf',
      parentId: 'folder-123',
      parentName: 'DestinationFolder',
      parentUri: 'https://drive.google.com/drive/folders/folder-123',
      mimeType: 'application/pdf',
      uri: 'https://drive.google.com/file/d/file-123/view',
    };
    expect(Value.Check(FileLocatorType, fullFileLocator)).toBe(true);
    expect(
      Value.Check(FileLocatorType, {
        id: 'file-123',
        name: 'Report.pdf',
        parentUri: 12345,
      })
    ).toBe(false);
    expect(
      Value.Check(FileLocatorType, {
        id: 'file-123',
        name: 'Report.pdf',
        parentUri: undefined,
      })
    ).toBe(true);

    const minimalFileLocator: FileLocator = {
      id: 'file-456',
      name: 'Summary.docx',
    };
    expect(Value.Check(FileLocatorType, minimalFileLocator)).toBe(true);

    const missingId = {
      name: 'Summary.docx',
    };
    expect(Value.Check(FileLocatorType, missingId)).toBe(false);

    const missingName = {
      id: 'file-456',
    };
    expect(Value.Check(FileLocatorType, missingName)).toBe(false);

    const invalidUriType = {
      id: 'file-456',
      name: 'Summary.docx',
      uri: 12345,
    };
    expect(Value.Check(FileLocatorType, invalidUriType)).toBe(false);
  });

  it('should export SourceFileSchema and validate valid and invalid source files', () => {
    expect(SourceFileSchema).toBeDefined();

    const fullSourceFile: SourceFile = {
      id: 'file-123',
      name: 'Report.pdf',
      mimeType: 'application/pdf',
      origin: 'drive',
    };
    expect(Value.Check(SourceFileSchema, fullSourceFile)).toBe(true);

    const minimalSourceFile: SourceFile = {
      id: 'file-456',
      origin: 'uploaded',
    };
    expect(Value.Check(SourceFileSchema, minimalSourceFile)).toBe(true);

    const missingOrigin = {
      id: 'file-456',
    };
    expect(Value.Check(SourceFileSchema, missingOrigin)).toBe(false);

    const invalidOrigin = {
      id: 'file-456',
      origin: 's3',
    };
    expect(Value.Check(SourceFileSchema, invalidOrigin)).toBe(false);

    const missingId = {
      name: 'Report.pdf',
      origin: 'drive',
    };
    expect(Value.Check(SourceFileSchema, missingId)).toBe(false);

    const invalidIdType = {
      id: 12345,
      name: 'Report.pdf',
      origin: 'drive',
    };
    expect(Value.Check(SourceFileSchema, invalidIdType)).toBe(false);

    const invalidNameType = {
      id: 'file-123',
      name: 999,
      origin: 'drive',
    };
    expect(Value.Check(SourceFileSchema, invalidNameType)).toBe(false);

    const invalidMimeType = {
      id: 'file-123',
      mimeType: true,
      origin: 'drive',
    };
    expect(Value.Check(SourceFileSchema, invalidMimeType)).toBe(false);

    const binarySourceFile = {
      id: 'att-123',
      name: 'Invoice.pdf',
      mimeType: 'application/pdf',
      content: new Uint8Array([1, 2, 3]),
      origin: 'gmail-attachment',
    };
    expect(Value.Check(SourceFileSchema, binarySourceFile)).toBe(true);

    const invalidContentSourceFile = {
      id: 'att-123',
      content: 'not a Uint8Array',
      origin: 'gmail-attachment',
    };
    expect(Value.Check(SourceFileSchema, invalidContentSourceFile)).toBe(false);
  });

  it('should export ActivityOutputType schema and validate valid and invalid outputs', () => {
    expect(ActivityOutputType).toBeDefined();
    const validOutput: ActivityOutput = {
      success: true,
      documentDataPatch: { newField: 'value' },
      contextVariables: { stepResult: 'success' },
      files: [
        {
          id: 'file-1',
          name: 'Doc.pdf',
          parentName: 'FolderA',
          mimeType: 'application/pdf',
          uri: 'https://drive.google.com/file/d/file-1/view',
        },
      ],
    };
    expect(Value.Check(ActivityOutputType, validOutput)).toBe(true);

    const emptyOutput: ActivityOutput = {};
    expect(Value.Check(ActivityOutputType, emptyOutput)).toBe(true);

    const invalidOutput = {
      success: 'not-a-boolean',
    };
    expect(Value.Check(ActivityOutputType, invalidOutput)).toBe(false);

    const invalidPatch = {
      documentDataPatch: 'not-an-object',
    };
    expect(Value.Check(ActivityOutputType, invalidPatch)).toBe(false);

    const invalidFiles = {
      files: [{ id: 'file-1' }], // missing name
    };
    expect(Value.Check(ActivityOutputType, invalidFiles)).toBe(false);
  });

  it('processDocument validates payload, dispatches Activity, and returns success result', async () => {
    const mockDispatcher: ActivityDispatcherPort = {
      dispatch: vi.fn().mockResolvedValue(undefined),
    };
    const mockDocumentTypes: DocumentType[] = [
      {
        key: 'submittal',
        name: 'Submittal Document',
        documentSchema: {
          fields: [
            {
              key: 'title',
              name: 'Title',
              type: 'string',
              required: true,
            },
            {
              key: 'notes',
              name: 'Notes',
              type: 'string',
              required: false,
            },
          ],
        },
        documentUiSchema: {
          events: {
            onSubmit: {
              catchAllWorkflow: 'SubmitSubmittalWorkflow',
            },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'SubmitSubmittalWorkflow',
              activitySequence: [
                {
                  type: 'LOG_DOCUMENT',
                  payload: { document: { title: 'Foundation Plan' } },
                },
              ],
            },
          ],
        },
      },
    ];
    const registryWithSubmittal = createCustomRegistry(mockDocumentTypes);
    const service = createDocumentService(mockDispatcher, registryWithSubmittal, defaultEvaluator);
    await service.initialize();

    const validDocument: Document = {
      id: 'rec-123',
      type: 'submittal',
      data: {
        title: 'Foundation Plan',
      },
    };

    const result = await service.processDocument(validDocument, 'onSubmit');
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(validDocument);
      expect(result.activities).toEqual([
        {
          type: 'LOG_DOCUMENT',
          payload: { document: { title: 'Foundation Plan' } },
        },
      ]);
    }

    expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
      {
        type: 'LOG_DOCUMENT',
        payload: { document: { title: 'Foundation Plan' } },
      },
      {
        document: validDocument,
        files: [],
        stepOutputs: {},
        contextVariables: {},
      }
    );
  });

  it('processDocument safely ignores unused or inactive keys in data payload', async () => {
    const mockDispatcher: ActivityDispatcherPort = {
      dispatch: vi.fn().mockResolvedValue(undefined),
    };
    const mockDocumentTypes: DocumentType[] = [
      {
        key: 'submittal',
        name: 'Submittal Document',
        documentSchema: {
          fields: [
            {
              key: 'title',
              name: 'Title',
              type: 'string',
              required: true,
            },
          ],
        },
        documentUiSchema: {
          events: {
            onSubmit: {
              catchAllWorkflow: 'SubmitSubmittalWorkflow',
            },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'SubmitSubmittalWorkflow',
              activitySequence: [
                {
                  type: 'LOG_DOCUMENT',
                  payload: { document: { title: 'Foundation Plan' } },
                },
              ],
            },
          ],
        },
      },
    ];
    const registryWithSubmittal = createCustomRegistry(mockDocumentTypes);
    const service = createDocumentService(mockDispatcher, registryWithSubmittal, defaultEvaluator);
    await service.initialize();

    const documentWithInactiveKeys: Document = {
      id: 'rec-123',
      type: 'submittal',
      data: {
        title: 'Foundation Plan',
        inactive_field_other_type: 'should be ignored',
        'invoiceNumber_invoice-project': 'INV-999',
      },
    };

    const result = await service.processDocument(documentWithInactiveKeys, 'onSubmit');
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data?.data).toEqual({
        title: 'Foundation Plan',
      });
      expect(result.data?.data).not.toHaveProperty('inactive_field_other_type');
      expect(result.data?.data).not.toHaveProperty('invoiceNumber_invoice-project');
    }
  });

  it('processDocument returns failure when dynamic field validation fails against compiled schema', async () => {
    const mockDispatcher: ActivityDispatcherPort = {
      dispatch: vi.fn(),
    };
    const mockDocumentTypes: DocumentType[] = [
      {
        key: 'submittal',
        name: 'Submittal Document',
        documentSchema: {
          fields: [
            {
              key: 'title',
              name: 'Title',
              type: 'string',
              required: true,
            },
          ],
        },
      },
    ];
    const registryWithSubmittal = createCustomRegistry(mockDocumentTypes);
    const service = createDocumentService(mockDispatcher, registryWithSubmittal, defaultEvaluator);
    await service.initialize();

    const missingRequiredField = {
      type: 'submittal',
      data: {},
    };

    const result = await service.processDocument(missingRequiredField);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.length).toBeGreaterThan(0);
    }
    expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('processDocument returns failure for unknown document type', async () => {
    const mockDispatcher: ActivityDispatcherPort = {
      dispatch: vi.fn(),
    };
    const service = createDocumentService(mockDispatcher, mockRegistry, defaultEvaluator);
    await service.initialize();

    const unknownTypeDocument = {
      type: 'unknown-type',
      data: { title: 'Test' },
    };

    const result = await service.processDocument(unknownTypeDocument);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors).toContain("Unknown document type: unknown-type");
    }
    expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('initialize throws fast-fail error if a DocumentType has an unsupported field type', async () => {
    const mockDispatcher: ActivityDispatcherPort = {
      dispatch: vi.fn(),
    };
    const invalidDocumentTypes: DocumentType[] = [
      {
        key: 'invalid-type',
        name: 'Invalid Type',
        documentSchema: {
          fields: [
            {
              key: 'invalidField',
              name: 'Invalid Field',
              type: 'unknown',
              required: true,
            },
          ],
        },
      },
    ];
    const registryWithInvalid: DocumentSchemaRegistryPort = {
      loadAll: vi.fn().mockResolvedValue(invalidDocumentTypes),
    };
    const service = createDocumentService(mockDispatcher, registryWithInvalid, defaultEvaluator);

    await expect(service.initialize()).rejects.toThrow(
      /Unsupported field type 'unknown'/
    );
  });

  it('processDocument returns failure and does not dispatch activity for invalid payload', async () => {
    const mockDispatcher: ActivityDispatcherPort = {
      dispatch: vi.fn(),
    };
    const service = createDocumentService(mockDispatcher, mockRegistry, defaultEvaluator);
    await service.initialize();

    const invalidDocument = {
      title: 123, // missing type and data
    };

    const result = await service.processDocument(invalidDocument);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.errors.length).toBeGreaterThan(0);
    }
    expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('processDocument returns failure for undefined or null payload', async () => {
    const mockDispatcher: ActivityDispatcherPort = {
      dispatch: vi.fn(),
    };
    const service = createDocumentService(mockDispatcher, mockRegistry, defaultEvaluator);
    await service.initialize();

    const resultUndefined = await service.processDocument(undefined);
    expect(resultUndefined.success).toBe(false);
    expect(mockDispatcher.dispatch).not.toHaveBeenCalled();

    const resultNull = await service.processDocument(null);
    expect(resultNull.success).toBe(false);
    expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('lazily compiles DocumentModel once and reuses compiled validator across processDocument calls', async () => {
    vi.resetModules();
    const { TypeCompiler: FreshTypeCompiler } = await import('@sinclair/typebox/compiler');
    const compileSpy = vi.spyOn(FreshTypeCompiler, 'Compile');

    const freshDomain = await import('./domain.js');
    expect(compileSpy).not.toHaveBeenCalled();

    const freshDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
    const submittalType: DocumentType = {
      key: 'submittal',
      name: 'Submittal Document',
      documentSchema: {
        fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
      },
    };
    const freshRegistry = createCustomRegistry([submittalType]);
    const freshCompiledRegistry: CompiledSchemaRegistryPort = {
      initialize: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockReturnValue({
        Check: () => true,
        Schema: () => Type.Object({}),
      }),
    };

    const freshService = new freshDomain.DocumentService(
      freshDispatcher,
      freshRegistry,
      defaultEvaluator,
      freshCompiledRegistry
    );
    await freshService.initialize();
    expect(compileSpy).not.toHaveBeenCalled();

    const firstRes = await freshService.processDocument({
      id: 'doc-1',
      type: 'submittal',
      data: { title: 'Spec 01' },
      sourceFiles: [{ id: 'file-1', origin: 'drive', content: new Uint8Array([1, 2, 3]) }],
    });
    expect(firstRes.success).toBe(true);
    expect(compileSpy).toHaveBeenCalledTimes(1);
    expect(compileSpy).toHaveBeenCalledWith(freshDomain.DocumentModel);

    const secondRes = await freshService.processDocument({
      id: 'doc-2',
      type: 'submittal',
      data: { title: 'Spec 02' },
    });
    expect(secondRes.success).toBe(true);

    const invalidRes = await freshService.processDocument({ title: 123 });
    expect(invalidRes.success).toBe(false);
    if (!invalidRes.success) {
      expect(invalidRes.errors.length).toBeGreaterThan(0);
    }

    expect(compileSpy).toHaveBeenCalledTimes(1);
    compileSpy.mockRestore();
  });

  describe('DocumentService CompiledSchemaRegistry integration', () => {
    it('accepts an injected CompiledSchemaRegistry instance and delegates schema lookups without calling TypeCompiler.Compile per-request', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn(),
      };
      const submittalType: DocumentType = {
        key: 'submittal',
        name: 'Submittal Document',
        documentSchema: {
          fields: [
            {
              key: 'title',
              name: 'Title',
              type: 'string',
              required: true,
            },
          ],
        },
      };

      const customRegistry = createCustomRegistry([submittalType]);
      const mockCompiled = {
        Check: vi.fn().mockReturnValue(true),
        Schema: vi.fn().mockReturnValue(Type.Object({})),
      };
      const mockCompiledRegistry: CompiledSchemaRegistryPort = {
        initialize: vi.fn().mockResolvedValue(undefined),
        get: vi.fn().mockReturnValue(mockCompiled),
      };

      const compileSpy = vi.spyOn(TypeCompiler, 'Compile');

      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator,
        mockCompiledRegistry
      );
      await service.initialize();

      expect(compileSpy).toHaveBeenCalledTimes(0);

      const validDoc: Document = {
        id: 'doc-1',
        type: 'submittal',
        data: { title: 'Test Document' },
      };

      const result = await service.processDocument(validDoc);
      expect(result.success).toBe(true);

      // First call may lazily compile DocumentModel once if not warmed up yet, never documentType schemas
      expect(compileSpy.mock.calls.filter(([schema]) => schema !== DocumentModel)).toEqual([]);
      compileSpy.mockClear();

      // Verify TypeCompiler.Compile is not called on per-request processDocument
      const secondResult = await service.processDocument(validDoc);
      expect(secondResult.success).toBe(true);
      expect(compileSpy).not.toHaveBeenCalled();
      compileSpy.mockRestore();
    });

    it('works with a mocked CompiledSchemaRegistryPort', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn(),
      };
      const submittalType: DocumentType = {
        key: 'submittal',
        name: 'Submittal Document',
        documentSchema: {
          fields: [
            {
              key: 'title',
              name: 'Title',
              type: 'string',
              required: true,
            },
          ],
        },
      };

      const mockCompiledSchema = {
        Check: vi.fn().mockReturnValue(true),
        Schema: vi.fn().mockReturnValue(Type.Object({})),
      } as unknown as ReturnType<CompiledSchemaRegistryPort['get']>;

      const mockRegistryWithTypes = createCustomRegistry([submittalType]);
      const mockCompiledRegistry: CompiledSchemaRegistryPort = {
        initialize: vi.fn().mockResolvedValue(undefined),
        get: vi.fn().mockReturnValue(mockCompiledSchema),
      };

      const service = createDocumentService(
        mockDispatcher,
        mockRegistryWithTypes,
        defaultEvaluator,
        mockCompiledRegistry
      );
      await service.initialize();

      expect(mockCompiledRegistry.initialize).toHaveBeenCalledTimes(1);
      expect(mockRegistryWithTypes.loadAll).toHaveBeenCalledTimes(1);

      const validDoc: Document = {
        id: 'doc-1',
        type: 'submittal',
        data: { title: 'Test Document' },
      };

      const result = await service.processDocument(validDoc);
      expect(result.success).toBe(true);
      expect(mockCompiledRegistry.get).toHaveBeenCalledWith('submittal');
    });
  });



  it('exports DocumentTypeSchema and validates valid DocumentType definitions', () => {
    expect(DocumentTypeSchema).toBeDefined();
    const validDocumentType: DocumentType = {
      key: 'submittal',
      name: 'Submittal Document',
      documentSchema: {
        fields: [
          {
            key: 'title',
            name: 'Title',
            type: 'string',
            required: true,
          },
        ],
      },
      documentUiSchema: {
        events: {
          onSubmit: {
            catchAllWorkflow: 'SubmitSubmittal',
          },
        },
      },
    };
    expect(Value.Check(DocumentTypeSchema, validDocumentType)).toBe(true);
  });

  it('DocumentTypeSchema validates definitions with allowEmptySourceFiles', () => {
    const documentTypeWithAllowEmpty: DocumentType = {
      key: 'comm-project',
      name: 'Communication Project',
      documentSchema: { fields: [] },
      allowEmptySourceFiles: true,
    };
    expect(Value.Check(DocumentTypeSchema, documentTypeWithAllowEmpty)).toBe(true);
    expect(documentTypeWithAllowEmpty.allowEmptySourceFiles).toBe(true);
  });

  it('DocumentTypeSchema validates definitions with maxSourceFiles and rejects invalid values', () => {
    const documentTypeWithMax: DocumentType = {
      key: 'submittal-arch',
      name: 'Submittal Arch',
      documentSchema: { fields: [] },
      maxSourceFiles: 1,
    };
    expect(Value.Check(DocumentTypeSchema, documentTypeWithMax)).toBe(true);
    expect(documentTypeWithMax.maxSourceFiles).toBe(1);
    expect(
      Value.Check(DocumentTypeSchema, { ...documentTypeWithMax, maxSourceFiles: 0 })
    ).toBe(false);
    expect(
      Value.Check(DocumentTypeSchema, { ...documentTypeWithMax, maxSourceFiles: -1 })
    ).toBe(false);
    expect(
      Value.Check(DocumentTypeSchema, { ...documentTypeWithMax, maxSourceFiles: 1.5 })
    ).toBe(false);
  });


  it('DocumentFieldOptionType requires source and key, with optional name', () => {
    const validOption = {
      source: 'direction',
      key: 'key',
      name: 'name',
    };
    expect(Value.Check(DocumentFieldOptionType, validOption)).toBe(true);

    const missingSource = {
      key: 'key',
      name: 'name',
    };
    expect(Value.Check(DocumentFieldOptionType, missingSource)).toBe(false);

    const missingKey = {
      source: 'direction',
      name: 'name',
    };
    expect(Value.Check(DocumentFieldOptionType, missingKey)).toBe(false);

    const missingName = {
      source: 'direction',
      key: 'key',
    };
    expect(Value.Check(DocumentFieldOptionType, missingName)).toBe(true);
    expect(Value.Check(FormDocumentFieldOptionType, missingName)).toBe(true);
  });

  it('DocumentFieldOptionType accepts optional allowUserInput boolean', () => {
    const optionWithAllowUserInputTrue = {
      source: 'direction',
      key: 'key',
      name: 'name',
      allowUserInput: true,
    };
    expect(Value.Check(DocumentFieldOptionType, optionWithAllowUserInputTrue)).toBe(true);

    const optionWithAllowUserInputFalse = {
      source: 'direction',
      key: 'key',
      name: 'name',
      allowUserInput: false,
    };
    expect(Value.Check(DocumentFieldOptionType, optionWithAllowUserInputFalse)).toBe(true);

    const optionWithInvalidAllowUserInput = {
      source: 'direction',
      key: 'key',
      name: 'name',
      allowUserInput: 'true',
    };
    expect(Value.Check(DocumentFieldOptionType, optionWithInvalidAllowUserInput)).toBe(false);
  });

  it('DocumentFieldOptionType rejects legacy dynamicConfig', () => {
    const validOption = {
      source: 'contactFolders',
      key: 'name',
      name: 'name',
      allowUserInput: true,
    };
    expect(Value.Check(DocumentFieldOptionType, validOption)).toBe(true);

    const optionWithLegacyDynamicConfig = {
      source: 'contactFolders',
      key: 'name',
      name: 'name',
      allowUserInput: true,
      dynamicConfig: {
        provider: 'google_drive',
        method: 'list_folders',
        relativePath: '1 Admin/Communication',
      },
    };
    expect(Value.Check(DocumentFieldOptionType, optionWithLegacyDynamicConfig)).toBe(false);
  });

  it('DocumentTypeSchema allows optional backend config stubs', () => {
    const documentTypeWithBackendConfigs: DocumentType = {
      key: 'submittal',
      name: 'Submittal Document',
      documentSchema: {
        fields: [
          {
            key: 'title',
            name: 'Title',
            type: 'string',
            required: true,
          },
        ],
      },
      documentUiSchema: {
        events: {
          onSubmit: {
            catchAllWorkflow: 'SubmitSubmittal',
          },
        },
      },
      documentWorkflowConfig: {
        workflows: [{ name: 'SubmitSubmittal' }],
      },
      storageContextConfig: {
        rootFolder: 'Submittals',
      },
    };

    expect(Value.Check(DocumentTypeSchema, documentTypeWithBackendConfigs)).toBe(true);
  });


  describe('DocumentSchemaOptionTupleType and DocumentSchemaType.options', () => {
    it('validates DocumentSchemaOptionTupleType as Record<string, unknown>', () => {
      expect(DocumentSchemaOptionTupleType).toBeDefined();
      const validTuple = { key: 'IN', name: 'Incoming', extra: 123 };
      expect(Value.Check(DocumentSchemaOptionTupleType, validTuple)).toBe(true);

      const invalidTuple = 'not-an-object';
      expect(Value.Check(DocumentSchemaOptionTupleType, invalidTuple)).toBe(false);
    });

    it('validates DocumentSchemaType.optionSources for document_log and google_drive providers alongside options and legacy dynamicConfig', () => {
      expect(
        Value.Check(OptionSourceSchema, {
          provider: 'document_log',
          properties: ['key', 'name', 'suffix', 'order'],
        })
      ).toBe(true);

      expect(
        Value.Check(OptionSourceSchema, {
          provider: 'google_drive',
          method: 'list_folders',
          relativePath: '1 Admin/Communication',
        })
      ).toBe(true);

      // Invalid: document_log without properties or with empty properties
      expect(Value.Check(OptionSourceSchema, { provider: 'document_log' })).toBe(false);
      expect(Value.Check(OptionSourceSchema, { provider: 'document_log', properties: [] })).toBe(false);
      // Invalid: unknown provider
      expect(Value.Check(OptionSourceSchema, { provider: 'unknown_provider', properties: ['key'] })).toBe(false);
      // Invalid: extra unknown property
      expect(
        Value.Check(OptionSourceSchema, { provider: 'document_log', properties: ['key'], sheetName: '_Config' })
      ).toBe(false);

      const schemaWithOptionSources = {
        fields: [
          {
            key: 'status',
            name: 'Status',
            type: 'string',
            required: true,
            options: { source: 'statuses', key: 'key', allowUserInput: false },
          },
          {
            key: 'contact',
            name: 'Contact',
            type: 'string',
            required: true,
            options: { source: 'contactFolders', key: 'key', name: 'name', allowUserInput: true },
          },
        ],
        optionSources: {
          statuses: { provider: 'document_log', properties: ['key'] },
          contactFolders: {
            provider: 'google_drive',
            method: 'list_folders',
            relativePath: '1 Admin/Communication',
          },
        },
        options: {
          direction: [{ key: 'IN', name: 'Incoming' }],
        },
      };
      expect(Value.Check(DocumentSchemaType, schemaWithOptionSources)).toBe(true);
    });

    it('buildDocumentTypeSchema compiles dynamic LookupFields with allowUserInput: false as string instead of Type.Never()', () => {
      const docType: DocumentType = {
        key: 'submittal-arch',
        name: 'Submittal Arch',
        documentSchema: {
          fields: [
            {
              key: 'status',
              name: 'Status',
              type: 'string',
              required: true,
              minLength: 1,
              options: { source: 'statuses', key: 'key', allowUserInput: false },
            },
            {
              key: 'action',
              name: 'Action',
              type: 'string',
              required: true,
              options: { source: 'actions', key: 'key', name: 'name' },
            },
          ],
          optionSources: {
            statuses: { provider: 'document_log', properties: ['key'] },
            actions: { provider: 'document_log', properties: ['key', 'name'] },
          },
        },
      };

      const compiled = TypeCompiler.Compile(buildDocumentTypeSchema(docType));
      expect(compiled.Check({ status: 'Open', action: 'REC' })).toBe(true);
      expect(compiled.Check({ status: '', action: 'REC' })).toBe(false);
    });

    it('validates DocumentSchemaType.options as optional Record<string, DocumentSchemaOptionTupleType[]>', () => {
      const validSchemaWithOptions = {
        fields: [{ key: 'f1', name: 'Field 1', type: 'string', required: true }],
        options: {
          direction: [
            { key: 'IN', name: 'Incoming' },
            { key: 'OT', name: 'Outgoing' },
          ],
        },
      };
      expect(Value.Check(DocumentSchemaType, validSchemaWithOptions)).toBe(true);

      const invalidSchemaWithOptions = {
        fields: [{ key: 'f1', name: 'Field 1', type: 'string', required: true }],
        options: {
          direction: 'invalid-not-array',
        },
      };
      expect(Value.Check(DocumentSchemaType, invalidSchemaWithOptions)).toBe(false);
    });
  });

  describe('DocumentIdentitySchemaType', () => {
    it('validates id, idDocument, and idGroup keys with extensible string properties', () => {
      expect(DocumentIdentitySchemaType).toBeDefined();

      const validIdentity = {
        id: '{{key}}',
        idDocument: '{{key}}-{{date}}',
        idGroup: '{{contact}}',
        customProperty: 'custom-value',
      };
      expect(Value.Check(DocumentIdentitySchemaType, validIdentity)).toBe(true);

      const validPartialIdentity = {
        id: '{{key}}',
      };
      expect(Value.Check(DocumentIdentitySchemaType, validPartialIdentity)).toBe(true);

      const emptyIdentity = {};
      expect(Value.Check(DocumentIdentitySchemaType, emptyIdentity)).toBe(true);

      const invalidNonStringValue = {
        id: 123,
      };
      expect(Value.Check(DocumentIdentitySchemaType, invalidNonStringValue)).toBe(false);

      const invalidNonStringExtensibleValue = {
        id: '{{key}}',
        customField: 999,
      };
      expect(Value.Check(DocumentIdentitySchemaType, invalidNonStringExtensibleValue)).toBe(false);
    });

    it('validates DocumentSchemaType.identity with DocumentIdentitySchemaType', () => {
      const schemaWithIdentity = {
        fields: [{ key: 'f1', name: 'Field 1', type: 'string', required: true }],
        identity: {
          id: '{{key}}',
          idDocument: '{{key}}-{{date}}',
          idGroup: '{{contact}}',
        },
      };
      expect(Value.Check(DocumentSchemaType, schemaWithIdentity)).toBe(true);

      const schemaWithInvalidIdentity = {
        fields: [{ key: 'f1', name: 'Field 1', type: 'string', required: true }],
        identity: {
          id: 123,
        },
      };
      expect(Value.Check(DocumentSchemaType, schemaWithInvalidIdentity)).toBe(false);
    });
  });

  describe('UiEventRuleType.matchFields', () => {
    it('accepts optional matchFields as Record<string, string>', () => {
      const validRule = {
        matchFields: {
          direction: 'IN',
          status: 'Active',
        },
        workflow: 'HandleIncoming',
      };
      expect(Value.Check(UiEventRuleType, validRule)).toBe(true);

      const ruleWithoutMatchFields = {
        workflow: 'HandleAll',
      };
      expect(Value.Check(UiEventRuleType, ruleWithoutMatchFields)).toBe(true);
    });

    it('rejects matchFields with non-string values', () => {
      const invalidRule = {
        matchFields: {
          direction: 123,
        },
        workflow: 'HandleIncoming',
      };
      expect(Value.Check(UiEventRuleType, invalidRule)).toBe(false);
    });
  });

  describe('DocumentFieldType.defaultValue', () => {
    it('accepts optional defaultValue as string', () => {
      const fieldWithDefault = {
        key: 'status',
        name: 'Status',
        type: 'string',
        required: false,
        defaultValue: 'Draft',
      };
      expect(Value.Check(DocumentFieldType, fieldWithDefault)).toBe(true);

      const fieldWithoutDefault = {
        key: 'status',
        name: 'Status',
        type: 'string',
        required: false,
      };
      expect(Value.Check(DocumentFieldType, fieldWithoutDefault)).toBe(true);
    });

    it('rejects non-string defaultValue', () => {
      const invalidField = {
        key: 'status',
        name: 'Status',
        type: 'string',
        required: false,
        defaultValue: 123,
      };
      expect(Value.Check(DocumentFieldType, invalidField)).toBe(false);
    });
  });

  describe('DocumentFieldType.required', () => {
    it('allows omitting required property and defaults to valid schema', () => {
      const fieldWithoutRequired = {
        key: 'description',
        name: 'Description',
        type: 'string',
      };
      expect(Value.Check(DocumentFieldType, fieldWithoutRequired)).toBe(true);
    });

    it('accepts boolean required property when provided', () => {
      const fieldWithRequiredTrue = {
        key: 'title',
        name: 'Title',
        type: 'string',
        required: true,
      };
      expect(Value.Check(DocumentFieldType, fieldWithRequiredTrue)).toBe(true);

      const fieldWithRequiredFalse = {
        key: 'notes',
        name: 'Notes',
        type: 'string',
        required: false,
      };
      expect(Value.Check(DocumentFieldType, fieldWithRequiredFalse)).toBe(true);
    });

    it('rejects non-boolean required property', () => {
      const fieldWithInvalidRequired = {
        key: 'title',
        name: 'Title',
        type: 'string',
        required: 'yes',
      };
      expect(Value.Check(DocumentFieldType, fieldWithInvalidRequired)).toBe(false);
    });
  });

  describe('DocumentFieldType.linkedField and FormDocumentFieldType.linkedField', () => {
    it('validates LinkedFieldSchema', () => {
      expect(Value.Check(LinkedFieldSchema, { sourceField: 'specTag', sourceProperty: 'name' })).toBe(true);
      expect(Value.Check(LinkedFieldSchema, { sourceField: '', sourceProperty: 'name' })).toBe(false);
      expect(Value.Check(LinkedFieldSchema, { sourceField: 'specTag', sourceProperty: '' })).toBe(false);
      expect(Value.Check(LinkedFieldSchema, { sourceField: 'specTag' })).toBe(false);
    });

    it('accepts optional linkedField on DocumentFieldType and FormDocumentFieldType', () => {
      const field = {
        key: 'specTitle',
        name: 'Spec Title',
        type: 'string',
        required: true,
        linkedField: {
          sourceField: 'specTag',
          sourceProperty: 'name',
        },
      };
      expect(Value.Check(DocumentFieldType, field)).toBe(true);
      expect(Value.Check(FormDocumentFieldType, field)).toBe(true);
    });

    it('rejects invalid linkedField on DocumentFieldType', () => {
      const field = {
        key: 'specTitle',
        name: 'Spec Title',
        type: 'string',
        required: true,
        linkedField: {
          sourceField: '',
          sourceProperty: 'name',
        },
      };
      expect(Value.Check(DocumentFieldType, field)).toBe(false);
    });
  });

  describe('formatValidationErrors', () => {
    it('returns empty array when there are no errors', () => {
      const Schema = DocumentModel;
      const validDocument = { id: 'rec-1', type: 'submittal', data: { subject: 'Submittal 1' } };
      expect(formatValidationErrors(Schema, validDocument)).toEqual([]);
    });

    it('returns formatted error string array with path and message for invalid value', () => {
      const Schema = DocumentModel;
      const invalidDocument = { id: 123, type: 'submittal' }; // id not string, missing data
      const formatted = formatValidationErrors(Schema, invalidDocument);
      expect(formatted.some((e) => e.includes('/id:'))).toBe(true);
      expect(formatted.some((e) => e.includes('/data:'))).toBe(true);
    });
  });

  describe('CalculatedFieldType and SystemContextSchema', () => {
    it('validates CalculatedFieldType with key, template, and optional description', () => {
      expect(CalculatedFieldType).toBeDefined();
      const validCalcField = {
        key: 'summary',
        template: '{{title}} - {{notes}}',
        description: 'Auto-generated summary',
      };
      expect(Value.Check(CalculatedFieldType, validCalcField)).toBe(true);

      const validWithoutDesc = {
        key: 'summary',
        template: '{{title}} - {{notes}}',
      };
      expect(Value.Check(CalculatedFieldType, validWithoutDesc)).toBe(true);

      const missingTemplate = {
        key: 'summary',
      };
      expect(Value.Check(CalculatedFieldType, missingTemplate)).toBe(false);

      const missingKey = {
        template: '{{title}}',
      };
      expect(Value.Check(CalculatedFieldType, missingKey)).toBe(false);
    });

    it('exports SystemContextSchema stub', () => {
      expect(SystemContextSchema).toBeDefined();
      expect(Value.Check(SystemContextSchema, {})).toBe(true);
    });

    it('validates DocumentSchemaType with optional calculatedFields', () => {
      const schemaWithCalcFields = {
        fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
        calculatedFields: [
          {
            key: 'fullTitle',
            template: 'PREFIX-{{title}}',
          },
        ],
      };
      expect(Value.Check(DocumentSchemaType, schemaWithCalcFields)).toBe(true);

      const schemaWithInvalidCalcFields = {
        fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
        calculatedFields: [
          {
            key: 'fullTitle',
            // missing template
          },
        ],
      };
      expect(Value.Check(DocumentSchemaType, schemaWithInvalidCalcFields)).toBe(false);
    });
  });

  describe('DocumentService calculatedFields evaluation', () => {
    it('evaluates calculatedFields against base payload and enriches document before dispatching activity', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              { key: 'contact', name: 'Contact', type: 'string', required: true },
              { key: 'date', name: 'Date', type: 'string', required: true },
            ],
            calculatedFields: [
              {
                key: 'testCalculatedField',
                template: '{{date}}-{{contact}}',
              },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'HandleCommWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'HandleCommWorkflow',
                activitySequence: [
                  {
                    type: 'LOG_DOCUMENT',
                    payload: { status: 'calculated' },
                  },
                ],
              },
            ],
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template, ctx) => {
          if (template === '{{date}}-{{contact}}') {
            return `${ctx.date}-${ctx.contact}`;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Alice',
          date: '260825',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data).toEqual({
          contact: 'Alice',
          date: '260825',
        });
        expect(result.data.calculated).toEqual({
          testCalculatedField: '260825-Alice',
        });
        expect(result.activities).toEqual([
          {
            type: 'LOG_DOCUMENT',
            payload: { status: 'calculated' },
          },
        ]);
      }

      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
        {
          type: 'LOG_DOCUMENT',
          payload: { status: 'calculated' },
        },
        {
          document: {
            ...inputDocument,
            calculated: {
              testCalculatedField: '260825-Alice',
            },
          },
          files: [],
          stepOutputs: {},
          contextVariables: {},
        }
      );
    });

    it('isolates calculatedFields under Document.calculated preventing property collisions when sharing the same key as a base field', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'submittal-arch',
          name: 'Submittal Arch',
          documentSchema: {
            fields: [
              { key: 'section', name: 'Spec Section', type: 'string', required: true },
              { key: 'number', name: 'Submittal Number', type: 'string', required: true },
            ],
            calculatedFields: [
              {
                key: 'number',
                template: '00{{number}}',
              },
            ],
          },
        },
      ];

      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue(mockDocumentTypes),
      };

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: { [key: string]: unknown }) => {
          if (template === '00{{number}}') {
            return `00${ctx.number}`;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'submittal-arch',
        data: {
          section: '081100',
          number: '123',
        },
      };

      const result = await service.processDocument(inputDocument);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data).toEqual({
          section: '081100',
          number: '123',
        });
        expect(result.data.calculated).toEqual({
          number: '00123',
        });
      }
    });

    it('preserves Document.calculated unchanged when applying ActivityOutput.documentDataPatch', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'PATCH_STEP') {
            return {
              documentDataPatch: {
                number: '999',
                patchField: 'new-val',
              },
            };
          }
          return undefined;
        }),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'submittal-arch',
          name: 'Submittal Arch',
          documentSchema: {
            fields: [
              { key: 'number', name: 'Submittal Number', type: 'string', required: true },
            ],
            calculatedFields: [
              {
                key: 'number',
                template: 'CALC-{{number}}',
              },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'PatchWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'PatchWorkflow',
                activitySequence: [
                  {
                    type: 'PATCH_STEP',
                    payload: {},
                  },
                ],
              },
            ],
          },
        },
      ];

      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue(mockDocumentTypes),
      };

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: { [key: string]: unknown }) => {
          if (template === 'CALC-{{number}}') {
            return `CALC-${ctx.number}`;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'submittal-arch',
        data: {
          number: '123',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data).toEqual({
          number: '999',
          patchField: 'new-val',
        });
        expect(result.data.calculated).toEqual({
          number: 'CALC-123',
        });
      }
    });

    it('evaluates calculatedFields with document space metadata and preserves space on document', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              { key: 'contact', name: 'Contact', type: 'string', required: true },
            ],
            calculatedFields: [
              {
                key: 'projectSummary',
                template: '{{space.name}} - {{contact}}',
              },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'HandleSpaceWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'HandleSpaceWorkflow',
                activitySequence: [
                  {
                    type: 'NOTIFY_SPACE',
                    payload: {
                      spaceName: '{{Document.space.name}}',
                      spaceId: '{{Document.space.id}}',
                      targetFolder: '{{Document.space.abstractStorageId}}',
                    },
                  },
                ],
              },
            ],
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template, ctx) => {
          if (template === '{{space.name}} - {{contact}}') {
            return `${(ctx.space as { name?: string })?.name} - ${ctx.contact}`;
          }
          if (template === '{{Document.space.name}}') {
            return (ctx.Document as { space?: { name?: string } })?.space?.name;
          }
          if (template === '{{Document.space.id}}') {
            return (ctx.Document as { space?: { id?: string } })?.space?.id;
          }
          if (template === '{{Document.space.abstractStorageId}}') {
            return (ctx.Document as { space?: { abstractStorageId?: string } })?.space?.abstractStorageId;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Alice',
        },
        space: {
          id: 'space-99',
          typeId: 'project',
          name: 'Project Orion',
          abstractStorageId: 'drive-folder-99',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.space).toEqual({
          id: 'space-99',
          typeId: 'project',
          name: 'Project Orion',
          abstractStorageId: 'drive-folder-99',
        });
        expect(result.data.data).toEqual({
          contact: 'Alice',
        });
        expect(result.data.calculated).toEqual({
          projectSummary: 'Project Orion - Alice',
        });
        expect(result.activities).toEqual([
          {
            type: 'NOTIFY_SPACE',
            payload: {
              spaceName: 'Project Orion',
              spaceId: 'space-99',
              targetFolder: 'drive-folder-99',
            },
          },
        ]);
      }
    });

    it('passes DocumentModel.space through processDocument without event or workflow execution', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              { key: 'contact', name: 'Contact', type: 'string', required: true },
            ],
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: { contact: 'Alice' },
        space: {
          id: 'space-101',
          typeId: 'project',
          name: 'Project Apollo',
          abstractStorageId: 'storage-drive-101',
        },
      };

      const result = await service.processDocument(inputDocument);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.space).toEqual({
          id: 'space-101',
          typeId: 'project',
          name: 'Project Apollo',
          abstractStorageId: 'storage-drive-101',
        });
      }
    });

    it('resolves templates referencing Document.space.abstractStorageId and Document.space.name in activity execution payloads', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              { key: 'contact', name: 'Contact', type: 'string', required: true },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'MoveWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'MoveWorkflow',
                activitySequence: [
                  {
                    type: 'MOVE_FILE',
                    payload: {
                      folderId: '{{Document.space.abstractStorageId}}',
                      displayName: '{{Document.space.name}}',
                    },
                  },
                ],
              },
            ],
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const evaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: TemplateEvaluationContext) => {
          return template.replace(/\{\{([^}]+)\}\}/g, (_, path) => {
            return path.split('.').reduce((acc: Record<string, unknown> | unknown, part: string) => (acc as Record<string, unknown>)?.[part], ctx) ?? '';
          });
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, evaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: { contact: 'Alice' },
        space: {
          id: 'space-202',
          typeId: 'project',
          name: 'Project Gemini',
          abstractStorageId: 'drive-gemini-202',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.activities).toEqual([
          {
            type: 'MOVE_FILE',
            payload: {
              folderId: 'drive-gemini-202',
              displayName: 'Project Gemini',
            },
          },
        ]);
      }

      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
        {
          type: 'MOVE_FILE',
          payload: {
            folderId: 'drive-gemini-202',
            displayName: 'Project Gemini',
          },
        },
        {
          document: inputDocument,
          files: [],
          stepOutputs: {},
          contextVariables: {},
        }
      );
    });

    it('strictly isolates calculatedFields evaluation context from each other (ADR 0003)', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'multi-calc',
          name: 'Multi Calc',
          documentSchema: {
            fields: [
              { key: 'base1', name: 'Base 1', type: 'string', required: true },
            ],
            calculatedFields: [
              { key: 'calc1', template: '{{base1}}-CALC1' },
              { key: 'calc2', template: '{{calc1}}-CALC2' },
            ],
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);

      const evaluatedContexts: { [key: string]: unknown }[] = [];
      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((_template, ctx) => {
          evaluatedContexts.push({ ...ctx });
          return 'result';
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      await service.processDocument({
        type: 'multi-calc',
        data: { base1: 'val1' },
      });

      expect(evaluatedContexts).toHaveLength(2);
      // Both evaluations must receive ONLY base payload (with Document.data) without Calc1
      expect(evaluatedContexts[0]).toEqual({
        base1: 'val1',
        Document: { type: 'multi-calc', data: { base1: 'val1' } },
      });
      expect(evaluatedContexts[1]).toEqual({
        base1: 'val1',
        Document: { type: 'multi-calc', data: { base1: 'val1' } },
      });
      expect(evaluatedContexts[1]).not.toHaveProperty('calc1');
    });
  });

  describe('DocumentService identity evaluation', () => {
    it('evaluates identity templates (id, idDocument, idGroup) and populates document before activity dispatch', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              { key: 'contact', name: 'Contact', type: 'string', required: true },
              { key: 'date', name: 'Date', type: 'string', required: true },
              { key: 'direction', name: 'Direction', type: 'string', required: true },
              { key: 'description', name: 'Description', type: 'string', required: true },
            ],
            identity: {
              id: '{{contact}}-{{date}}-{{direction}}-{{description}}',
              idDocument: '{{contact}}-{{date}}-{{direction}}-{{description}}',
              idGroup: '{{contact}}',
            },
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'IdentityWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'IdentityWorkflow',
                activitySequence: [
                  {
                    type: 'LOG_DOCUMENT',
                    payload: { status: 'identified' },
                  },
                ],
              },
            ],
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template, ctx) => {
          if (template === '{{contact}}-{{date}}-{{direction}}-{{description}}') {
            return `${ctx.contact}-${ctx.date}-${ctx.direction}-${ctx.description}`;
          }
          if (template === '{{contact}}') {
            return `${ctx.contact}`;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Alice',
          date: '260825',
          direction: 'IN',
          description: 'Project discussion',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.id).toBe('Alice-260825-IN-Project discussion');
        expect(result.data.idDocument).toBe('Alice-260825-IN-Project discussion');
        expect(result.data.idGroup).toBe('Alice');
        expect(result.data.data).toEqual({
          contact: 'Alice',
          date: '260825',
          direction: 'IN',
          description: 'Project discussion',
        });
        expect(result.activities).toEqual([
          {
            type: 'LOG_DOCUMENT',
            payload: { status: 'identified' },
          },
        ]);
      }

      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
        {
          type: 'LOG_DOCUMENT',
          payload: { status: 'identified' },
        },
        {
          document: {
            ...inputDocument,
            id: 'Alice-260825-IN-Project discussion',
            idDocument: 'Alice-260825-IN-Project discussion',
            idGroup: 'Alice',
          },
          files: [],
          stepOutputs: {},
          contextVariables: {},
        }
      );
    });

    it('strictly isolates identity evaluation context from calculatedFields and each other', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'calc-and-identity',
          name: 'Calc and Identity',
          documentSchema: {
            fields: [
              { key: 'contact', name: 'Contact', type: 'string', required: true },
            ],
            calculatedFields: [
              { key: 'derivedField', template: '{{contact}}-DERIVED' },
            ],
            identity: {
              id: '{{contact}}-ID',
              idDocument: '{{derivedField}}-DOCUMENT',
              idGroup: '{{id}}-GROUP',
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);

      const evaluatedContexts: { template: string; ctx: { [key: string]: unknown } }[] = [];
      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template, ctx) => {
          evaluatedContexts.push({ template, ctx: { ...ctx } });
          return 'eval-res';
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      await service.processDocument({
        type: 'calc-and-identity',
        data: { contact: 'Bob' },
      });

      // Total evaluations: 1 calculated field + 3 identity templates = 4
      expect(evaluatedContexts).toHaveLength(4);

      // All evaluations must only see basePayload { contact: 'Bob', Document: { ... } }
      for (const item of evaluatedContexts) {
        expect(item.ctx).toEqual({
          contact: 'Bob',
          Document: { type: 'calc-and-identity', data: { contact: 'Bob' } },
        });
        expect(item.ctx).not.toHaveProperty('derivedField');
        expect(item.ctx).not.toHaveProperty('id');
        expect(item.ctx).not.toHaveProperty('idDocument');
        expect(item.ctx).not.toHaveProperty('idGroup');
      }
    });
  });

  describe('DocumentService LookupFields validation', () => {
    it('accepts valid string inputs matching option tuple key for lookup fields', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              {
                key: 'direction',
                name: 'Direction',
                type: 'string',
                required: true,
                options: {
                  source: 'direction',
                  key: 'key',
                  name: 'name',
                },
              },
            ],
            options: {
              direction: [
                { key: 'IN', name: 'Incoming' },
                { key: 'OT', name: 'Outgoing' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const validDocument: Document = {
        type: 'comm-project',
        data: {
          direction: 'IN',
        },
      };

      const result = await service.processDocument(validDocument);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data).toEqual({ direction: { key: 'IN', name: 'Incoming' } });
        expect(result.activities).toEqual([]);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it('rejects invalid string inputs not matching any option tuple key for lookup fields', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              {
                key: 'direction',
                name: 'Direction',
                type: 'string',
                required: true,
                options: {
                  source: 'direction',
                  key: 'key',
                  name: 'name',
                },
              },
            ],
            options: {
              direction: [
                { key: 'IN', name: 'Incoming' },
                { key: 'OT', name: 'Outgoing' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const invalidDocument = {
        type: 'comm-project',
        data: {
          direction: 'INVALID_DIR',
        },
      };

      const result = await service.processDocument(invalidDocument);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors.length).toBeGreaterThan(0);
        expect(result.errors.some((err) => err.includes('/direction:'))).toBe(true);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it('accepts optional lookup fields when omitted, but rejects invalid strings when provided', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              {
                key: 'direction',
                name: 'Direction',
                type: 'string',
                required: false,
                options: {
                  source: 'direction',
                  key: 'key',
                  name: 'name',
                },
              },
            ],
            options: {
              direction: [
                { key: 'IN', name: 'Incoming' },
                { key: 'OT', name: 'Outgoing' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      // Omitting optional lookup field
      const emptyDocument: Document = {
        type: 'comm-project',
        data: {},
      };
      const emptyResult = await service.processDocument(emptyDocument);
      expect(emptyResult.success).toBe(true);
      if (emptyResult.success) {
        expect(emptyResult.data.data).toEqual({});
      }

      // Providing valid option
      const validDocument: Document = {
        type: 'comm-project',
        data: {
          direction: 'OT',
        },
      };
      const validResult = await service.processDocument(validDocument);
      expect(validResult.success).toBe(true);
      if (validResult.success) {
        expect(validResult.data.data).toEqual({ direction: { key: 'OT', name: 'Outgoing' } });
      }

      // Providing invalid option
      const invalidDocument = {
        type: 'comm-project',
        data: {
          direction: 'UNKNOWN',
        },
      };
      const invalidResult = await service.processDocument(invalidDocument);
      expect(invalidResult.success).toBe(false);
      if (!invalidResult.success) {
        expect(invalidResult.errors.some((err) => err.includes('/direction:'))).toBe(true);
      }
    });

    it('rejects inputs when lookup field options source is missing or empty', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              {
                key: 'category',
                name: 'Category',
                type: 'string',
                required: true,
                options: {
                  source: 'missingSource',
                  key: 'key',
                  name: 'name',
                },
              },
            ],
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const documentWithMissingSourceVal = {
        type: 'comm-project',
        data: {
          category: 'AnyValue',
        },
      };
      const result = await service.processDocument(documentWithMissingSourceVal);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors.some((err) => err.includes('/category:'))).toBe(true);
      }
    });

    it('accepts arbitrary string inputs when lookup field has allowUserInput: true (combo-box)', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              {
                key: 'direction',
                name: 'Direction',
                type: 'string',
                required: true,
                options: {
                  source: 'direction',
                  key: 'key',
                  name: 'name',
                  allowUserInput: true,
                },
              },
            ],
            options: {
              direction: [
                { key: 'IN', name: 'Incoming' },
                { key: 'OT', name: 'Outgoing' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      // Accepts standard option from list and enriches to matched tuple
      const optionDocument: Document = {
        type: 'comm-project',
        data: {
          direction: 'IN',
        },
      };
      const optionResult = await service.processDocument(optionDocument);
      expect(optionResult.success).toBe(true);
      if (optionResult.success) {
        expect(optionResult.data.data).toEqual({ direction: { key: 'IN', name: 'Incoming' } });
        expect(optionResult.activities).toEqual([]);
      }

      // Accepts arbitrary custom text string outside option list and synthesizes fallback tuple
      const customDocument: Document = {
        type: 'comm-project',
        data: {
          direction: 'Custom External Message',
        },
      };
      const customResult = await service.processDocument(customDocument);
      expect(customResult.success).toBe(true);
      if (customResult.success) {
        expect(customResult.data.data).toEqual({
          direction: {
            key: 'Custom External Message',
            name: 'Custom External Message',
          },
        });
        expect(customResult.activities).toEqual([]);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it('omits optional LookupField from Document.data when submitted as empty or whitespace-only string', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'test-optional-lookup',
          name: 'Test Optional Lookup',
          documentSchema: {
            fields: [
              {
                key: 'specTag',
                name: 'Spec Tag',
                type: 'string',
                required: true,
                options: {
                  source: 'specs',
                  key: 'key',
                  allowUserInput: true,
                },
              },
              {
                key: 'relatedTag',
                name: 'Related Tag',
                type: 'string',
                required: false,
                options: {
                  source: 'specs',
                  key: 'key',
                  allowUserInput: true,
                },
              },
            ],
            options: {
              specs: [
                { key: 'AC102', name: 'HOOK' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      // Test with empty string ""
      const docWithEmpty: Document = {
        type: 'test-optional-lookup',
        data: {
          specTag: 'AC102',
          relatedTag: '',
        },
      };
      const resultEmpty = await service.processDocument(docWithEmpty);
      expect(resultEmpty.success).toBe(true);
      if (resultEmpty.success) {
        expect(resultEmpty.data.data.specTag).toEqual({ key: 'AC102', name: 'HOOK' });
        expect(resultEmpty.data.data).not.toHaveProperty('relatedTag');
      }

      // Test with whitespace string "   "
      const docWithWhitespace: Document = {
        type: 'test-optional-lookup',
        data: {
          specTag: 'AC102',
          relatedTag: '   ',
        },
      };
      const resultWhitespace = await service.processDocument(docWithWhitespace);
      expect(resultWhitespace.success).toBe(true);
      if (resultWhitespace.success) {
        expect(resultWhitespace.data.data.specTag).toEqual({ key: 'AC102', name: 'HOOK' });
        expect(resultWhitespace.data.data).not.toHaveProperty('relatedTag');
      }
    });

    it('rejects non-string input when allowUserInput: true', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              {
                key: 'direction',
                name: 'Direction',
                type: 'string',
                required: true,
                options: {
                  source: 'direction',
                  key: 'key',
                  name: 'name',
                  allowUserInput: true,
                },
              },
            ],
            options: {
              direction: [
                { key: 'IN', name: 'Incoming' },
                { key: 'OT', name: 'Outgoing' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const invalidTypeDocument = {
        type: 'comm-project',
        data: {
          direction: 12345,
        },
      };
      const result = await service.processDocument(invalidTypeDocument);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors.some((err) => err.includes('/direction:'))).toBe(true);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it('enriches primitive string with entire source tuple including auxiliary properties before activity dispatch', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'submittal',
          name: 'Submittal Document',
          documentSchema: {
            fields: [
              { key: 'title', name: 'Title', type: 'string', required: true },
              {
                key: 'status',
                name: 'Status',
                type: 'string',
                required: true,
                options: {
                  source: 'statuses',
                  key: 'code',
                  name: 'label',
                },
              },
            ],
            options: {
              statuses: [
                {
                  code: 'APP',
                  label: 'Approved',
                  description: 'Fully approved without exceptions',
                  color: '#00FF00',
                  requiresSignature: true,
                },
                {
                  code: 'REJ',
                  label: 'Rejected',
                  description: 'Rejected by structural engineer',
                  color: '#FF0000',
                  requiresSignature: false,
                },
              ],
            },
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'SubmitWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'SubmitWorkflow',
                activitySequence: [
                  {
                    type: 'LOG_DOCUMENT',
                    payload: { status: 'submittal_filed' },
                  },
                ],
              },
            ],
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        id: 'rec-sub-1',
        type: 'submittal',
        data: {
          title: 'Foundation Plan Review',
          status: 'APP',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data).toEqual({
          title: 'Foundation Plan Review',
          status: {
            code: 'APP',
            label: 'Approved',
            description: 'Fully approved without exceptions',
            color: '#00FF00',
            requiresSignature: true,
          },
        });

        expect(result.activities).toEqual([
          {
            type: 'LOG_DOCUMENT',
            payload: { status: 'submittal_filed' },
          },
        ]);
      }

      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
        {
          type: 'LOG_DOCUMENT',
          payload: { status: 'submittal_filed' },
        },
        {
          document: {
            id: 'rec-sub-1',
            type: 'submittal',
            data: {
              title: 'Foundation Plan Review',
              status: {
                code: 'APP',
                label: 'Approved',
                description: 'Fully approved without exceptions',
                color: '#00FF00',
                requiresSignature: true,
              },
            },
          },
          files: [],
          stepOutputs: {},
          contextVariables: {},
        }
      );
    });

    it('synthesizes fallback tuple for combo-boxes mapping custom string to schema key and name', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'vendor-document',
          name: 'Vendor Document',
          documentSchema: {
            fields: [
              {
                key: 'supplierType',
                name: 'Supplier Type',
                type: 'string',
                required: true,
                options: {
                  source: 'supplierTypes',
                  key: 'typeCode',
                  name: 'typeDisplayName',
                  allowUserInput: true,
                },
              },
            ],
            options: {
              supplierTypes: [
                { typeCode: 'CON', typeDisplayName: 'Concrete Subcontractor' },
                { typeCode: 'STL', typeDisplayName: 'Steel Fabricator' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'vendor-document',
        data: {
          supplierType: 'Custom Acoustic Consultant',
        },
      };

      const result = await service.processDocument(inputDocument);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data).toEqual({
          supplierType: {
            typeCode: 'Custom Acoustic Consultant',
            typeDisplayName: 'Custom Acoustic Consultant',
          },
        });
      }
    });

    it('matches LookupField option by display name (nameProp) resolving full tuple', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'submittal-test',
          name: 'Submittal Test',
          documentSchema: {
            fields: [
              {
                key: 'action',
                name: 'Action',
                type: 'string',
                required: true,
                options: {
                  source: 'actions',
                  key: 'key',
                  name: 'name',
                },
              },
              {
                key: 'contact',
                name: 'Contact',
                type: 'string',
                required: true,
                options: {
                  source: 'contacts',
                  key: 'key',
                  name: 'name',
                  allowUserInput: true,
                },
              },
            ],
            options: {
              actions: [
                { key: 'REC', name: 'Received', suffix: '', order: '1' },
                { key: 'REF', name: 'Referred', suffix: '_REF', order: '2' },
              ],
              contacts: [
                { key: 'PMG', name: 'Pavarini McGovern', type: 'Contractor' },
                { key: 'FXC', name: 'FX Collaborative', type: 'Architect' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      // Passing display name for both action and contact
      const docWithDisplayNames: Document = {
        type: 'submittal-test',
        data: {
          action: 'Received',
          contact: 'Pavarini McGovern',
        },
      };

      const result = await service.processDocument(docWithDisplayNames);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data).toEqual({
          action: { key: 'REC', name: 'Received', suffix: '', order: '1' },
          contact: { key: 'PMG', name: 'Pavarini McGovern', type: 'Contractor' },
        });
      }

      // Also accepts key directly
      const docWithKeys: Document = {
        type: 'submittal-test',
        data: {
          action: 'REF',
          contact: 'FXC',
        },
      };
      const resultKeys = await service.processDocument(docWithKeys);
      expect(resultKeys.success).toBe(true);
      if (resultKeys.success) {
        expect(resultKeys.data.data).toEqual({
          action: { key: 'REF', name: 'Referred', suffix: '_REF', order: '2' },
          contact: { key: 'FXC', name: 'FX Collaborative', type: 'Architect' },
        });
      }
    });

    it('synthesizes custom user-input fallback tuple omitting name when options.name is not configured', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'status-test',
          name: 'Status Test',
          documentSchema: {
            fields: [
              {
                key: 'status',
                name: 'Status',
                type: 'string',
                required: true,
                options: {
                  source: 'statuses',
                  key: 'key',
                  allowUserInput: true,
                },
              },
            ],
            options: {
              statuses: [
                { key: 'Open' },
                { key: 'Closed' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const docWithCustomStatus: Document = {
        type: 'status-test',
        data: {
          status: 'Custom In-Progress Status',
        },
      };

      const result = await service.processDocument(docWithCustomStatus);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data).toEqual({
          status: {
            key: 'Custom In-Progress Status',
          },
        });
        expect((result.data.data.status as Record<string, unknown>).name).toBeUndefined();
      }
    });

    it('preserves raw punctuation in Document.data and identity while scoping sanitizeFilePath strictly to file path assembly in workflow activities', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              {
                key: 'contact',
                name: 'Contact',
                type: 'string',
                required: true,
                options: {
                  source: 'contactFolders',
                  key: 'key',
                  name: 'name',
                  allowUserInput: true,
                },
              },
              { key: 'date', name: 'Date', type: 'string', required: true },
              {
                key: 'direction',
                name: 'Direction',
                type: 'string',
                required: true,
                options: {
                  source: 'direction',
                  key: 'key',
                  name: 'name',
                },
              },
              {
                key: 'description',
                name: 'Description',
                type: 'string',
                required: true,
              },
            ],
            calculatedFields: [
              {
                key: 'commFolderName',
                template: '{{date}} {{direction.key}} - {{description}}',
              },
            ],
            identity: {
              id: '{{contact.key}}-{{date}}-{{direction.key}}-{{description}}',
              idDocument: '{{contact.key}}-{{date}}-{{direction.key}}-{{description}}',
              idGroup: '{{contact.key}}',
            },
            options: {
              direction: [
                { key: 'IN', name: 'Incoming' },
                { key: 'OT', name: 'Outgoing' },
              ],
            },
          },
          storageContextConfig: {
            basePath: '1 Admin/Communication',
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'FileComm' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'FileComm',
                activitySequence: [
                  {
                    type: 'MOVE_FILE',
                    payload: {
                      rootStorageId: '{{Document.space.abstractStorageId}}',
                      parentPath: '{{StorageContext.basePath}}',
                      folderName: '{{Document.data.contact.key}}/{{Document.calculated.commFolderName}}',
                    },
                  },
                ],
              },
            ],
          },
        },
      ];

      const customRegistry = createCustomRegistry(mockDocumentTypes);
      const service = createDocumentService(mockDispatcher, customRegistry, new HandlebarsAdapter());
      await service.initialize();

      const rawContact = 'Client: /Bad*Name?|With<Disallowed>"Chars\\And\x07Control. .';
      const rawDescription = 'Meeting / Discussion: Issue *123? ...';
      const inputDocument: Document = {
        type: 'comm-project',
        space: {
          id: 'sp-1',
          name: 'Space 1',
          typeId: 'projects',
          abstractStorageId: 'drive-root-1',
        },
        data: {
          contact: `  ${rawContact} `,
          date: '260920',
          direction: 'IN',
          description: rawDescription,
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      // Raw non-path characters and punctuation are preserved in Document.data, calculatedFields, and identity
      expect(result.data.data.contact).toEqual({
        key: rawContact,
        name: rawContact,
      });
      expect(result.data.data.description).toBe(rawDescription);
      expect(result.data.calculated?.commFolderName).toBe(`260920 IN - ${rawDescription}`);
      expect(result.data.id).toBe(`${rawContact}-260920-IN-${rawDescription}`);
      expect(result.data.idGroup).toBe(rawContact);

      // File path assembly sanitizes interpolated Document values while preserving template '/' separators
      expect(result.activities[0]).toEqual({
        type: 'MOVE_FILE',
        payload: {
          rootStorageId: 'drive-root-1',
          parentPath: '1 Admin/Communication',
          folderName: 'Client- -Bad-Name--With-Disallowed--Chars-And-Control/260920 IN - Meeting - Discussion- Issue -123-',
        },
      });
    });

    it('passes enriched tuple context seamlessly to Handlebars evaluator for calculatedFields and identity', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'comm-project',
          name: 'Communication Project',
          documentSchema: {
            fields: [
              { key: 'contact', name: 'Contact', type: 'string', required: true },
              { key: 'date', name: 'Date', type: 'string', required: true },
              {
                key: 'direction',
                name: 'Direction',
                type: 'string',
                required: true,
                options: {
                  source: 'direction',
                  key: 'key',
                  name: 'name',
                },
              },
              {
                key: 'deliveryMethod',
                name: 'Delivery Method',
                type: 'string',
                required: true,
                options: {
                  source: 'deliveryMethods',
                  key: 'code',
                  name: 'title',
                  allowUserInput: true,
                },
              },
            ],
            calculatedFields: [
              {
                key: 'fullSummary',
                template: '{{direction.name}} from {{contact}} via {{deliveryMethod.title}}',
              },
            ],
            identity: {
              id: '{{contact}}-{{date}}-{{direction.key}}-{{deliveryMethod.code}}',
              idDocument: '{{contact}}-{{date}}-{{direction.key}}-{{deliveryMethod.code}}',
              idGroup: '{{contact}}',
            },
            options: {
              direction: [
                { key: 'IN', name: 'Incoming' },
                { key: 'OT', name: 'Outgoing' },
              ],
              deliveryMethods: [
                { code: 'EML', title: 'Email Delivery' },
                { code: 'FED', title: 'FedEx Courier' },
              ],
            },
          },
        },
      ];
      const customRegistry = createCustomRegistry(mockDocumentTypes);

      const evaluatedContexts: { template: string; ctx: { [key: string]: unknown } }[] = [];
      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template, ctx) => {
          evaluatedContexts.push({ template, ctx: JSON.parse(JSON.stringify(ctx)) });
          if (template === '{{direction.name}} from {{contact}} via {{deliveryMethod.title}}') {
            const dir = ctx.direction as { name: string };
            const del = ctx.deliveryMethod as { title: string };
            return `${dir.name} from ${ctx.contact} via ${del.title}`;
          }
          if (template === '{{contact}}-{{date}}-{{direction.key}}-{{deliveryMethod.code}}') {
            const dir = ctx.direction as { key: string };
            const del = ctx.deliveryMethod as { code: string };
            return `${ctx.contact}-${ctx.date}-${dir.key}-${del.code}`;
          }
          if (template === '{{contact}}') {
            return `${ctx.contact}`;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      // Test with matched direction tuple and synthesized deliveryMethod fallback tuple
      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Alice',
          date: '260825',
          direction: 'IN',
          deliveryMethod: 'Hand Carried Drone', // arbitrary combo-box input
        },
      };

      const result = await service.processDocument(inputDocument);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.id).toBe('Alice-260825-IN-Hand Carried Drone');
        expect(result.data.idDocument).toBe('Alice-260825-IN-Hand Carried Drone');
        expect(result.data.idGroup).toBe('Alice');
        expect(result.data.data).toEqual({
          contact: 'Alice',
          date: '260825',
          direction: {
            key: 'IN',
            name: 'Incoming',
          },
          deliveryMethod: {
            code: 'Hand Carried Drone',
            title: 'Hand Carried Drone',
          },
        });
        expect(result.data.calculated).toEqual({
          fullSummary: 'Incoming from Alice via Hand Carried Drone',
        });
      }

      // Verify that all Handlebars evaluation calls received the enriched tuple objects in context
      for (const call of evaluatedContexts) {
        expect(call.ctx.direction).toEqual({ key: 'IN', name: 'Incoming' });
        expect(call.ctx.deliveryMethod).toEqual({
          code: 'Hand Carried Drone',
          title: 'Hand Carried Drone',
        });
      }
    });
  });

  describe('documentWorkflowConfig and WorkflowType validation', () => {
    it('validates WorkflowType with name and optional activitySequence', () => {
      const validWorkflow = {
        name: 'ProcessSubmission',
        activitySequence: [
          {
            type: 'LOG_DOCUMENT',
            payload: { key: 'value' },
          },
        ],
      };
      expect(Value.Check(WorkflowType, validWorkflow)).toBe(true);

      const workflowWithoutActivities = {
        name: 'EmptyWorkflow',
      };
      expect(Value.Check(WorkflowType, workflowWithoutActivities)).toBe(true);

      const invalidWorkflow = {
        // missing name
        activitySequence: [],
      };
      expect(Value.Check(WorkflowType, invalidWorkflow)).toBe(false);
    });

    it('validates DocumentWorkflowConfigType with workflows array', () => {
      const validConfig = {
        workflows: [
          { name: 'Workflow1' },
          { name: 'Workflow2', activitySequence: [] },
        ],
      };
      expect(Value.Check(DocumentWorkflowConfigType, validConfig)).toBe(true);

      const invalidConfig = {
        workflows: 'not-an-array',
      };
      expect(Value.Check(DocumentWorkflowConfigType, invalidConfig)).toBe(false);
    });
  });

  describe('DocumentService Event Routing & Workflow Dispatch', () => {
    const mockWorkflowDocumentType: DocumentType = {
      key: 'comm-project',
      name: 'Communication Project',
      documentSchema: {
        fields: [
          { key: 'contact', name: 'Contact', type: 'string', required: true },
          { key: 'date', name: 'Date', type: 'string', required: true },
          {
            key: 'direction',
            name: 'Direction',
            type: 'string',
            required: true,
            options: {
              source: 'direction',
              key: 'key',
              name: 'name',
            },
          },
          { key: 'description', name: 'Description', type: 'string', required: true },
        ],
        calculatedFields: [
          {
            key: 'testCalculatedField',
            template: '{{date}}-{{direction.key}}-{{contact}}-{{description}}',
          },
        ],
        identity: {
          id: '{{contact}}-{{date}}-{{direction.key}}-{{description}}',
          idDocument: '{{contact}}-{{date}}-{{direction.key}}-{{description}}',
          idGroup: '{{contact}}',
        },
        options: {
          direction: [
            { key: 'IN', name: 'Incoming' },
            { key: 'OT', name: 'Outgoing' },
          ],
        },
      },
      documentUiSchema: {
        events: {
          onSubmit: {
            rules: [
              {
                matchFields: {
                  direction: 'IN',
                },
                workflow: 'IncomingWorkflow',
              },
              {
                matchFields: {
                  direction: 'OT',
                  contact: '_Client - AAA',
                },
                workflow: 'ClientOutgoingWorkflow',
              },
            ],
            catchAllWorkflow: 'GeneralCommWorkflow',
          },
          onNoMatchEvent: {
            rules: [
              {
                matchFields: {
                  direction: 'NON_EXISTENT',
                },
                workflow: 'NeverMatchesWorkflow',
              },
            ],
          },
          onMissingWorkflowEvent: {
            catchAllWorkflow: 'NonExistentWorkflow',
          },
        },
      },
      documentWorkflowConfig: {
        workflows: [
          {
            name: 'IncomingWorkflow',
            activitySequence: [
              {
                type: 'LOG_DOCUMENT',
                payload: { step: 1, action: 'log_incoming' },
              },
              {
                type: 'NOTIFY_TEAM',
                payload: { step: 2, channel: 'inbound-docs' },
              },
            ],
          },
          {
            name: 'ClientOutgoingWorkflow',
            activitySequence: [
              {
                type: 'CLIENT_ACTIVITY',
                payload: { step: 1, target: 'client' },
              },
            ],
          },
          {
            name: 'GeneralCommWorkflow',
            activitySequence: [
              {
                type: 'GENERAL_ACTIVITY',
                payload: { action: 'general' },
              },
            ],
          },
        ],
      },
    };

    const mockEvaluator: TemplateEvaluatorPort = {
      validate: vi.fn().mockReturnValue(true),
      evaluate: vi.fn().mockImplementation((template, ctx) => {
        if (template === '{{date}}-{{direction.key}}-{{contact}}-{{description}}') {
          const dir = ctx.direction as { key: string };
          return `${ctx.date}-${dir.key}-${ctx.contact}-${ctx.description}`;
        }
        if (template === '{{contact}}-{{date}}-{{direction.key}}-{{description}}') {
          const dir = ctx.direction as { key: string };
          return `${ctx.contact}-${ctx.date}-${dir.key}-${ctx.description}`;
        }
        if (template === '{{contact}}') {
          return `${ctx.contact}`;
        }
        return template;
      }),
    };

    it('matches first event rule against enriched lookup tuple and dispatches activity sequence', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([mockWorkflowDocumentType]),
      };
      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Jane Doe',
          date: '260825',
          direction: 'IN',
          description: 'Inbound message',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.activities).toHaveLength(2);
        expect(result.activities).toEqual([
          { type: 'LOG_DOCUMENT', payload: { step: 1, action: 'log_incoming' } },
          { type: 'NOTIFY_TEAM', payload: { step: 2, channel: 'inbound-docs' } },
        ]);
      }

      const expectedDispatchedContext: ActivityExecutionContext = {
        document: {
          type: 'comm-project',
          id: 'Jane Doe-260825-IN-Inbound message',
          idDocument: 'Jane Doe-260825-IN-Inbound message',
          idGroup: 'Jane Doe',
          data: {
            contact: 'Jane Doe',
            date: '260825',
            direction: { key: 'IN', name: 'Incoming' },
            description: 'Inbound message',
          },
          calculated: {
            testCalculatedField: '260825-IN-Jane Doe-Inbound message',
          },
        },
        files: [],
        stepOutputs: {},
        contextVariables: {},
      };

      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(2);
      expect(mockDispatcher.dispatch).toHaveBeenNthCalledWith(
        1,
        {
          type: 'LOG_DOCUMENT',
          payload: { step: 1, action: 'log_incoming' },
        },
        expectedDispatchedContext
      );
      expect(mockDispatcher.dispatch).toHaveBeenNthCalledWith(
        2,
        {
          type: 'NOTIFY_TEAM',
          payload: { step: 2, channel: 'inbound-docs' },
        },
        expectedDispatchedContext
      );
    });

    it('matches multi-field rule (contact + direction) and dispatches activity', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([mockWorkflowDocumentType]),
      };
      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: '_Client - AAA',
          date: '260826',
          direction: 'OT',
          description: 'ASR 06 Design Changes',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.activities).toEqual([
          { type: 'CLIENT_ACTIVITY', payload: { step: 1, target: 'client' } },
        ]);
      }

      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
        {
          type: 'CLIENT_ACTIVITY',
          payload: { step: 1, target: 'client' },
        },
        {
          document: {
            type: 'comm-project',
            id: '_Client - AAA-260826-OT-ASR 06 Design Changes',
            idDocument: '_Client - AAA-260826-OT-ASR 06 Design Changes',
            idGroup: '_Client - AAA',
            data: {
              contact: '_Client - AAA',
              date: '260826',
              direction: { key: 'OT', name: 'Outgoing' },
              description: 'ASR 06 Design Changes',
            },
            calculated: {
              testCalculatedField: '260826-OT-_Client - AAA-ASR 06 Design Changes',
            },
          },
          files: [],
          stepOutputs: {},
          contextVariables: {},
        }
      );
    });

    it('falls back to catchAllWorkflow when no rules match', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([mockWorkflowDocumentType]),
      };
      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Other Contractor',
          date: '260826',
          direction: 'OT',
          description: 'Outbound to other contractor',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.activities).toEqual([
          { type: 'GENERAL_ACTIVITY', payload: { action: 'general' } },
        ]);
      }

      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
        {
          type: 'GENERAL_ACTIVITY',
          payload: { action: 'general' },
        },
        {
          document: {
            type: 'comm-project',
            id: 'Other Contractor-260826-OT-Outbound to other contractor',
            idDocument: 'Other Contractor-260826-OT-Outbound to other contractor',
            idGroup: 'Other Contractor',
            data: {
              contact: 'Other Contractor',
              date: '260826',
              direction: { key: 'OT', name: 'Outgoing' },
              description: 'Outbound to other contractor',
            },
            calculated: {
              testCalculatedField: '260826-OT-Other Contractor-Outbound to other contractor',
            },
          },
          files: [],
          stepOutputs: {},
          contextVariables: {},
        }
      );
    });

    it('returns success with activities: [] when no rules match and no catch-all exists', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([mockWorkflowDocumentType]),
      };
      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Anyone',
          date: '260826',
          direction: 'OT',
          description: 'Testing no match event',
        },
      };

      const result = await service.processDocument(inputDocument, 'onNoMatchEvent');
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.activities).toEqual([]);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it('returns success with activities: [] when eventName is omitted or not found in config', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([mockWorkflowDocumentType]),
      };
      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Jane Doe',
          date: '260825',
          direction: 'IN',
          description: 'Inbound message',
        },
      };

      // When eventName is undefined
      const resultNoEvent = await service.processDocument(inputDocument);
      expect(resultNoEvent.success).toBe(true);
      if (resultNoEvent.success) {
        expect(resultNoEvent.activities).toEqual([]);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();

      // When eventName does not exist
      const resultUnknownEvent = await service.processDocument(inputDocument, 'onNonExistentEvent');
      expect(resultUnknownEvent.success).toBe(true);
      if (resultUnknownEvent.success) {
        expect(resultUnknownEvent.activities).toEqual([]);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it('throws runtime error when matched workflow is missing from configuration', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([mockWorkflowDocumentType]),
      };
      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Jane Doe',
          date: '260825',
          direction: 'IN',
          description: 'Test message',
        },
      };

      await expect(service.processDocument(inputDocument, 'onMissingWorkflowEvent')).rejects.toThrow(
        /Workflow 'NonExistentWorkflow' not found in configuration for DocumentType 'comm-project'/
      );
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });
  });

  describe('Activity payload Handlebars template resolution', () => {
    it('evaluates activity payload template strings using TemplateEvaluatorPort with context { Document, documentSchema } before dispatch', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };

      const documentTypeWithTemplates: DocumentType = {
        key: 'comm-project',
        name: 'Communication Project',
        documentSchema: {
          fields: [
            { key: 'contact', name: 'Contact Person', type: 'string', required: true },
            { key: 'subject', name: 'Subject', type: 'string', required: true },
          ],
          calculatedFields: [
            { key: 'fullSubject', template: 'PROJ-{{subject}}' },
          ],
          identity: {
            id: 'REC-{{contact}}',
          },
        },
        documentUiSchema: {
          events: {
            onSubmit: {
              catchAllWorkflow: 'DispatchActivityWorkflow',
            },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'DispatchActivityWorkflow',
              activitySequence: [
                {
                  type: 'NOTIFY_CLIENT',
                  payload: {
                    recipient: '{{Document.data.contact}}',
                    documentId: '{{Document.id}}',
                    subject: '{{Document.calculated.fullSubject}}',
                    schemaField: '{{documentSchema.fields.[0].name}}',
                    staticNumber: 42,
                    staticBoolean: true,
                    nested: {
                      message: 'Hello {{Document.data.contact}}',
                      tags: ['tag-{{Document.data.contact}}', 'constant-tag'],
                    },
                  },
                },
              ],
            },
          ],
        },
      };

      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([documentTypeWithTemplates]),
      };

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: { [key: string]: unknown }) => {
          if (template === 'PROJ-{{subject}}') {
            return `PROJ-${ctx.subject}`;
          }
          if (template === 'REC-{{contact}}') {
            return `REC-${ctx.contact}`;
          }
          if (template === '{{Document.data.contact}}') {
            const document = ctx.Document as Document;
            return document.data.contact as string;
          }
          if (template === '{{Document.id}}') {
            const document = ctx.Document as Document;
            return document.id as string;
          }
          if (template === '{{Document.calculated.fullSubject}}') {
            const document = ctx.Document as Document;
            return document.calculated?.fullSubject as string;
          }
          if (template === '{{documentSchema.fields.[0].name}}') {
            const schema = ctx.documentSchema as DocumentType['documentSchema'];
            return schema.fields[0].name;
          }
          if (template === 'Hello {{Document.data.contact}}') {
            const document = ctx.Document as Document;
            return `Hello ${document.data.contact}`;
          }
          if (template === 'tag-{{Document.data.contact}}') {
            const document = ctx.Document as Document;
            return `tag-${document.data.contact}`;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: 'Jane Doe',
          subject: 'Review Meeting',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');

      expect(result.success).toBe(true);

      const expectedEnrichedDocument: Document = {
        type: 'comm-project',
        id: 'REC-Jane Doe',
        data: {
          contact: 'Jane Doe',
          subject: 'Review Meeting',
        },
        calculated: {
          fullSubject: 'PROJ-Review Meeting',
        },
      };

      const expectedResolvedPayload = {
        recipient: 'Jane Doe',
        documentId: 'REC-Jane Doe',
        subject: 'PROJ-Review Meeting',
        schemaField: 'Contact Person',
        staticNumber: 42,
        staticBoolean: true,
        nested: {
          message: 'Hello Jane Doe',
          tags: ['tag-Jane Doe', 'constant-tag'],
        },
      };

      const expectedActivity = {
        type: 'NOTIFY_CLIENT',
        payload: expectedResolvedPayload,
      };

      if (result.success) {
        expect(result.data).toEqual(expectedEnrichedDocument);
        expect(result.activities).toEqual([expectedActivity]);
      }

      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(1);
      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(expectedActivity, {
        document: expectedEnrichedDocument,
        files: [],
        stepOutputs: {},
        contextVariables: {},
      });

      // Verify that mockEvaluator was called with the exact required context
      expect(mockEvaluator.evaluate).toHaveBeenCalledWith(
        '{{Document.data.contact}}',
        expect.objectContaining({
          Document: expectedEnrichedDocument,
          documentSchema: documentTypeWithTemplates.documentSchema,
        })
      );
    });
  });

  describe('Pre-evaluated Storage Context', () => {
    it('exports StorageContextConfigType and validates config object', () => {
      expect(StorageContextConfigType).toBeDefined();
      const validConfig: StorageContextConfig = {
        folder: '1Admin/Communication/{{Document.data.contact}}',
        root: 'Projects',
      };
      expect(Value.Check(StorageContextConfigType, validConfig)).toBe(true);
    });

    it('pre-evaluates storageContextConfig using { Document: enrichedDocument } and injects StorageContext into Activity evaluation context', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };

      const documentTypeWithStorageContext: DocumentType = {
        key: 'comm-project',
        name: 'Communication Project',
        documentSchema: {
          fields: [
            { key: 'contact', name: 'Contact Person', type: 'string', required: true },
            { key: 'date', name: 'Date', type: 'string', required: true },
            { key: 'direction', name: 'Direction', type: 'string', required: true },
            { key: 'description', name: 'Description', type: 'string', required: true },
          ],
          calculatedFields: [
            { key: 'summary', template: '{{date}} {{direction}} - {{description}}' },
          ],
        },
        documentUiSchema: {
          events: {
            onSubmit: {
              catchAllWorkflow: 'StorageWorkflow',
            },
          },
        },
        storageContextConfig: {
          folder: '1Admin/Communication/{{Document.data.contact}}',
          subfolder: 'Archive/{{Document.data.direction}}',
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'StorageWorkflow',
              activitySequence: [
                {
                  type: 'CREATE_FILE',
                  payload: {
                    targetPath: '{{StorageContext.folder}}/{{Document.calculated.summary}}',
                    archivePath: '{{StorageContext.subfolder}}/{{Document.data.date}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([documentTypeWithStorageContext]),
      };

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: { [key: string]: unknown }) => {
          if (template === '{{date}} {{direction}} - {{description}}') {
            return `${ctx.date} ${ctx.direction} - ${ctx.description}`;
          }
          if (template === '1Admin/Communication/{{Document.data.contact}}') {
            const document = ctx.Document as Document;
            return `1Admin/Communication/${document.data.contact}`;
          }
          if (template === 'Archive/{{Document.data.direction}}') {
            const document = ctx.Document as Document;
            return `Archive/${document.data.direction}`;
          }
          if (template === '{{StorageContext.folder}}/{{Document.calculated.summary}}') {
            const storageContext = ctx.StorageContext as { folder: string; subfolder: string };
            const document = ctx.Document as Document;
            return `${storageContext.folder}/${document.calculated?.summary}`;
          }
          if (template === '{{StorageContext.subfolder}}/{{Document.data.date}}') {
            const storageContext = ctx.StorageContext as { folder: string; subfolder: string };
            const document = ctx.Document as Document;
            return `${storageContext.subfolder}/${document.data.date}`;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'comm-project',
        data: {
          contact: '_Client - AAA',
          date: '260826',
          direction: 'OT',
          description: 'ASR 06 Design Changes',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');

      expect(result.success).toBe(true);

      const expectedEnrichedDocument: Document = {
        type: 'comm-project',
        data: {
          contact: '_Client - AAA',
          date: '260826',
          direction: 'OT',
          description: 'ASR 06 Design Changes',
        },
        calculated: {
          summary: '260826 OT - ASR 06 Design Changes',
        },
      };

      const expectedStorageContext = {
        folder: '1Admin/Communication/_Client - AAA',
        subfolder: 'Archive/OT',
      };

      const expectedActivity: Activity = {
        type: 'CREATE_FILE',
        payload: {
          targetPath: '1Admin/Communication/_Client - AAA/260826 OT - ASR 06 Design Changes',
          archivePath: 'Archive/OT/260826',
        },
      };

      if (result.success) {
        expect(result.data).toEqual(expectedEnrichedDocument);
        expect(result.activities).toEqual([expectedActivity]);
      }

      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(expectedActivity, {
        document: expectedEnrichedDocument,
        files: [],
        stepOutputs: {},
        contextVariables: {},
      });

      // Verify that storageContextConfig was pre-evaluated with { Document: enrichedDocument }
      expect(mockEvaluator.evaluate).toHaveBeenCalledWith(
        '1Admin/Communication/{{Document.data.contact}}',
        { Document: expectedEnrichedDocument }
      );
      expect(mockEvaluator.evaluate).toHaveBeenCalledWith(
        'Archive/{{Document.data.direction}}',
        { Document: expectedEnrichedDocument }
      );

      // Verify that activity evaluation context received StorageContext
      expect(mockEvaluator.evaluate).toHaveBeenCalledWith(
        '{{StorageContext.folder}}/{{Document.calculated.summary}}',
        expect.objectContaining({
          Document: expectedEnrichedDocument,
          documentSchema: documentTypeWithStorageContext.documentSchema,
          StorageContext: expectedStorageContext,
        })
      );
    });

    it('pre-evaluates nested structures in storageContextConfig recursively against { Document: enrichedDocument }', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };

      const documentTypeWithNestedStorage: DocumentType = {
        key: 'project',
        name: 'Project',
        documentSchema: {
          fields: [
            { key: 'code', name: 'Code', type: 'string', required: true },
          ],
        },
        documentUiSchema: {
          events: {
            onSubmit: {
              catchAllWorkflow: 'NestedStorageWorkflow',
            },
          },
        },
        storageContextConfig: {
          paths: {
            root: 'Projects/{{Document.data.code}}',
            subfolders: ['Drawings/{{Document.data.code}}', 'Specs'],
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'NestedStorageWorkflow',
              activitySequence: [
                {
                  type: 'CREATE_STRUCTURE',
                  payload: {
                    rootPath: '{{StorageContext.paths.root}}',
                    drawingsPath: '{{StorageContext.paths.subfolders.[0]}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([documentTypeWithNestedStorage]),
      };

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: { [key: string]: unknown }) => {
          if (template === 'Projects/{{Document.data.code}}') {
            const document = ctx.Document as Document;
            return `Projects/${document.data.code}`;
          }
          if (template === 'Drawings/{{Document.data.code}}') {
            const document = ctx.Document as Document;
            return `Drawings/${document.data.code}`;
          }
          if (template === '{{StorageContext.paths.root}}') {
            const storage = ctx.StorageContext as { paths: { root: string; subfolders: string[] } };
            return storage.paths.root;
          }
          if (template === '{{StorageContext.paths.subfolders.[0]}}') {
            const storage = ctx.StorageContext as { paths: { root: string; subfolders: string[] } };
            return storage.paths.subfolders[0];
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'project',
        data: {
          code: 'PRJ-100',
        },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);

      const expectedActivity: Activity = {
        type: 'CREATE_STRUCTURE',
        payload: {
          rootPath: 'Projects/PRJ-100',
          drawingsPath: 'Drawings/PRJ-100',
        },
      };

      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(expectedActivity, {
        document: inputDocument,
        files: [],
        stepOutputs: {},
        contextVariables: {},
      });
    });

    it('does not inject StorageContext into evaluation context when storageContextConfig is omitted', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };

      const documentTypeWithoutStorage: DocumentType = {
        key: 'simple',
        name: 'Simple',
        documentSchema: {
          fields: [{ key: 'name', name: 'Name', type: 'string', required: true }],
        },
        documentUiSchema: {
          events: {
            onSubmit: {
              catchAllWorkflow: 'SimpleWorkflow',
            },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'SimpleWorkflow',
              activitySequence: [
                {
                  type: 'NOTIFY',
                  payload: {
                    name: '{{Document.data.name}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([documentTypeWithoutStorage]),
      };

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: { [key: string]: unknown }) => {
          if (template === '{{Document.data.name}}') {
            const document = ctx.Document as Document;
            return document.data.name as string;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'simple',
        data: { name: 'Alice' },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);

      expect(mockEvaluator.evaluate).toHaveBeenCalledWith(
        '{{Document.data.name}}',
        expect.not.objectContaining({
          StorageContext: expect.anything(),
        })
      );
    });
  });

  describe('Token-free Activity Dispatch & Isolation', () => {
    const testDocumentType: DocumentType = {
      key: 'secureDocument',
      name: 'Secure Document',
      documentSchema: {
        fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
        calculatedFields: [
          {
            key: 'calculatedTitle',
            template: 'PREFIX-{{title}}',
          },
        ],
        identity: {
          id: 'ID-{{title}}',
        },
      },
      documentUiSchema: {
        events: {
          onSubmit: {
            catchAllWorkflow: 'ExecuteSecureAction',
          },
        },
      },
      storageContextConfig: {
        folder: 'DynamicFolder-{{Document.data.title}}',
      },
      documentWorkflowConfig: {
        workflows: [
          {
            name: 'ExecuteSecureAction',
            activitySequence: [
              {
                type: 'MOVE_FILE',
                payload: {
                  folder: '{{StorageContext.folder}}',
                  fileTitle: '{{Document.data.title}}',
                },
              },
            ],
          },
        ],
      },
    };

    it('dispatches Activity with token-free ActivityExecutionContext excluding credentials and resources', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };

      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([testDocumentType]),
      };

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: { [key: string]: unknown }) => {
          if (template === 'PREFIX-{{title}}') return `PREFIX-${ctx.title}`;
          if (template === 'ID-{{title}}') return `ID-${ctx.title}`;
          if (template === 'DynamicFolder-{{Document.data.title}}') {
            const document = ctx.Document as Document;
            return `DynamicFolder-${document.data.title}`;
          }
          if (template === '{{StorageContext.folder}}') {
            const storageCtx = ctx.StorageContext as { folder: string };
            return storageCtx.folder;
          }
          if (template === '{{Document.data.title}}') {
            const document = ctx.Document as Document;
            return document.data.title as string;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'secureDocument',
        data: { title: 'SecretDoc' },
      };

      const result = await service.processDocument(
        inputDocument,
        'onSubmit'
      );

      expect(result.success).toBe(true);
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(1);
      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
        {
          type: 'MOVE_FILE',
          payload: {
            folder: 'DynamicFolder-SecretDoc',
            fileTitle: 'SecretDoc',
          },
        },
        {
          document: {
            id: 'ID-SecretDoc',
            type: 'secureDocument',
            data: { title: 'SecretDoc' },
            calculated: { calculatedTitle: 'PREFIX-SecretDoc' },
          },
          files: [],
          stepOutputs: {},
          contextVariables: {},
        }
      );

      const dispatchedContext = vi.mocked(mockDispatcher.dispatch).mock.calls[0]?.[1];
      expect(dispatchedContext).toBeDefined();
      expect('credentials' in (dispatchedContext as object)).toBe(false);
      expect('resources' in (dispatchedContext as object)).toBe(false);
    });

    it('isolates TemplateEvaluatorPort evaluation context from external authentication parameters', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };

      const customRegistry: DocumentSchemaRegistryPort = {
        loadAll: vi.fn().mockResolvedValue([testDocumentType]),
      };

      const capturedContexts: Array<{ [key: string]: unknown }> = [];
      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: { [key: string]: unknown }) => {
          capturedContexts.push({ ...ctx });
          if (template === 'PREFIX-{{title}}') return `PREFIX-${ctx.title}`;
          if (template === 'ID-{{title}}') return `ID-${ctx.title}`;
          if (template === 'DynamicFolder-{{Document.data.title}}') {
            const document = ctx.Document as Document;
            return `DynamicFolder-${document.data.title}`;
          }
          if (template === '{{StorageContext.folder}}') {
            const storageCtx = ctx.StorageContext as { folder: string };
            return storageCtx?.folder ?? '';
          }
          if (template === '{{Document.data.title}}') {
            const document = ctx.Document as Document;
            return (document?.data?.title as string) ?? '';
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'secureDocument',
        data: { title: 'SensitiveDocument' },
      };

      await service.processDocument(
        inputDocument,
        'onSubmit'
      );

      // Verify that none of the evaluation contexts passed to mockEvaluator.evaluate contain sensitive keys
      expect(capturedContexts.length).toBeGreaterThan(0);
      for (const evalCtx of capturedContexts) {
        expect(evalCtx).not.toHaveProperty('credentials');
        expect(evalCtx).not.toHaveProperty('resources');
        expect(JSON.stringify(evalCtx)).not.toContain('SUPER_SECRET_OAUTH_TOKEN_NEVER_EXPOSE');
      }
    });
  });

  describe('DocumentService in-flight context merging', () => {
    it('merges documentDataPatch and contextVariables from previous activity into subsequent activity payload evaluation', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'doc-process',
          name: 'Document Process',
          documentSchema: {
            fields: [
              { key: 'title', name: 'Title', type: 'string', required: true },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'MultiStepWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'MultiStepWorkflow',
                activitySequence: [
                  {
                    type: 'STEP_ONE',
                    payload: { initial: '{{Document.data.title}}' },
                  },
                  {
                    type: 'STEP_TWO',
                    payload: {
                      fromPatch: '{{Document.data.generatedFileId}}',
                      fromContext: '{{stepOneStatus}}',
                    },
                  },
                ],
              },
            ],
          },
        },
      ];

      const customRegistry = createCustomRegistry(mockDocumentTypes);

      const capturedDispatches: Activity[] = [];
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          capturedDispatches.push(activity);
          if (activity.type === 'STEP_ONE') {
            return {
              success: true,
              documentDataPatch: { generatedFileId: 'file-xyz-987' },
              contextVariables: { stepOneStatus: 'COMPLETED_SUCCESS' },
            };
          }
          return { success: true };
        }),
      };

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: TemplateEvaluationContext) => {
          if (template === '{{Document.data.title}}') {
            return (ctx.Document as Document)?.data?.title as string;
          }
          if (template === '{{Document.data.generatedFileId}}') {
            return (ctx.Document as Document)?.data?.generatedFileId as string;
          }
          if (template === '{{stepOneStatus}}') {
            return ctx.stepOneStatus as string;
          }
          return template;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'doc-process',
        data: { title: 'Initial Document' },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');

      expect(result.success).toBe(true);
      if (!result.success) return;

      // Final returned document data contains patched fields
      expect(result.data.data).toEqual({
        title: 'Initial Document',
        generatedFileId: 'file-xyz-987',
      });

      // Step two received the resolved payload from in-flight merged context
      expect(capturedDispatches).toHaveLength(2);
      expect(capturedDispatches[0]).toEqual({
        type: 'STEP_ONE',
        payload: { initial: 'Initial Document' },
      });
      expect(capturedDispatches[1]).toEqual({
        type: 'STEP_TWO',
        payload: {
          fromPatch: 'file-xyz-987',
          fromContext: 'COMPLETED_SUCCESS',
        },
      });
    });

    it('accumulates patches across multiple chained activities', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'multi-stage',
          name: 'Multi Stage',
          documentSchema: {
            fields: [
              { key: 'step0', name: 'Step 0', type: 'string', required: true },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'ChainedWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'ChainedWorkflow',
                activitySequence: [
                  {
                    type: 'STAGE_A',
                    payload: {},
                  },
                  {
                    type: 'STAGE_B',
                    payload: {},
                  },
                  {
                    type: 'STAGE_C',
                    payload: {},
                  },
                ],
              },
            ],
          },
        },
      ];

      const customRegistry = createCustomRegistry(mockDocumentTypes);

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'STAGE_A') {
            return { documentDataPatch: { patchA: 'valA' } };
          }
          if (activity.type === 'STAGE_B') {
            return { documentDataPatch: { patchB: 'valB' } };
          }
          return undefined;
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'multi-stage',
        data: { step0: 'init' },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.data.data).toEqual({
        step0: 'init',
        patchA: 'valA',
        patchB: 'valB',
      });
    });

    it('propagates documentDataPatch from activity output to subsequent activity in sequence', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'log-pipeline',
          name: 'Log Pipeline',
          documentSchema: {
            fields: [
              { key: 'inputMsg', name: 'Input Message', type: 'string', required: true },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'LogWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'LogWorkflow',
                activitySequence: [
                  {
                    type: 'STEP_ONE',
                    payload: {
                      message: 'First step',
                    },
                  },
                  {
                    type: 'STEP_TWO',
                    payload: {
                      message: 'Second step using enriched state',
                      receivedEnrichedState: '{{Document.data.enrichedState}}',
                    },
                  },
                ],
              },
            ],
          },
        },
      ];

      const customRegistry = createCustomRegistry(mockDocumentTypes);

      const mockEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(true),
        evaluate: vi.fn().mockImplementation((template: string, ctx: TemplateEvaluationContext) => {
          if (template === '{{Document.data.enrichedState}}') {
            return (ctx.Document as Document)?.data?.enrichedState as string;
          }
          return template;
        }),
      };

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation((activity: Activity) => {
          if (activity.type === 'STEP_ONE') {
            return {
              success: true,
              documentDataPatch: { enrichedState: 'state-123' },
            };
          }
          return undefined;
        }),
      };
      const service = createDocumentService(mockDispatcher, customRegistry, mockEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'log-pipeline',
        data: { inputMsg: 'Hello' },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.data.data).toEqual({
        inputMsg: 'Hello',
        enrichedState: 'state-123',
      });

      expect(result.activities).toHaveLength(2);
      expect(result.activities[1].payload).toEqual({
        message: 'Second step using enriched state',
        receivedEnrichedState: 'state-123',
      });
    });

    it('halts workflow execution and returns failure when activity returns success: false with error', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'failing-doc',
          name: 'Failing Document',
          documentSchema: {
            fields: [
              { key: 'title', name: 'Title', type: 'string', required: true },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'FailingWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'FailingWorkflow',
                activitySequence: [
                  {
                    type: 'STEP_FAIL',
                    payload: {},
                  },
                  {
                    type: 'STEP_NEVER_RUN',
                    payload: {},
                  },
                ],
              },
            ],
          },
        },
      ];

      const customRegistry = createCustomRegistry(mockDocumentTypes);

      const capturedActivities: string[] = [];
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          capturedActivities.push(activity.type);
          if (activity.type === 'STEP_FAIL') {
            return {
              success: false,
              error: 'Database connection dropped',
            };
          }
          return { success: true };
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'failing-doc',
        data: { title: 'Test Fail' },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(false);
      if (result.success) return;

      expect(result.errors).toEqual(['Database connection dropped']);
      expect(capturedActivities).toEqual(['STEP_FAIL']);
    });

    it('collects activity outputs including FileLocators and exposes them in ProcessDocumentResult.outputs', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'multi-step-doc',
          name: 'Multi Step Document',
          documentSchema: {
            fields: [
              { key: 'title', name: 'Title', type: 'string', required: true },
            ],
          },
          documentUiSchema: {
            events: {
              onSubmit: {
                catchAllWorkflow: 'MultiStepWorkflow',
              },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'MultiStepWorkflow',
                activitySequence: [
                  {
                    type: 'STEP_1_FILE',
                    payload: {},
                  },
                  {
                    type: 'STEP_2_VOID',
                    payload: {},
                  },
                  {
                    type: 'STEP_3_FILE',
                    payload: {},
                  },
                ],
              },
            ],
          },
        },
      ];

      const customRegistry = createCustomRegistry(mockDocumentTypes);

      const file1: FileLocator = {
        id: 'file-step-1',
        name: 'Step1.pdf',
        parentName: 'Folder1',
        mimeType: 'application/pdf',
        uri: 'https://drive.google.com/file/d/file-step-1/view',
      };

      const file3: FileLocator = {
        id: 'file-step-3',
        name: 'FinalStep3.pdf',
        parentName: 'DestinationFolder',
        mimeType: 'application/pdf',
        uri: 'https://drive.google.com/file/d/file-step-3/view',
      };

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'STEP_1_FILE') {
            return {
              success: true,
              files: [file1],
            };
          }
          if (activity.type === 'STEP_2_VOID') {
            return undefined; // void return
          }
          if (activity.type === 'STEP_3_FILE') {
            return {
              success: true,
              files: [file3],
            };
          }
        }),
      };

      const service = createDocumentService(mockDispatcher, customRegistry, defaultEvaluator);
      await service.initialize();

      const inputDocument: Document = {
        type: 'multi-step-doc',
        data: { title: 'Test Multi Step' },
      };

      const result = await service.processDocument(inputDocument, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.outputs).toEqual([
        {
          success: true,
          files: [file1],
        },
        {
          success: true,
          files: [file3],
        },
      ]);
    });
  });

  describe('DocumentService Shared Pipeline Reducer (ActivityExecutionContext)', () => {
    it('seeds initial frozen ActivityExecutionContext and preserves optional Activity.id on dispatched and returned activities', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'single-step-id',
          name: 'Single Step Id',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'SingleStepWorkflow' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'SingleStepWorkflow',
                activitySequence: [
                  {
                    id: 'movePrimary',
                    type: 'MOVE_FILE',
                    payload: { title: '{{Document.data.title}}' },
                  },
                ],
              },
            ],
          },
        },
      ];

      const capturedCalls: Array<{ activity: Activity; context?: ActivityExecutionContext | undefined }> = [];
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity, context?: ActivityExecutionContext) => {
          capturedCalls.push({ activity, context });
          return { success: true };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        new HandlebarsAdapter()
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'single-step-id', data: { title: 'Spec 01' } },
        'onSubmit'
      );

      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.activities).toEqual([
        {
          id: 'movePrimary',
          type: 'MOVE_FILE',
          payload: { title: 'Spec 01' },
        },
      ]);

      expect(capturedCalls).toHaveLength(1);
      const initialCtx = capturedCalls[0].context;
      expect(initialCtx).toBeDefined();
      expect(initialCtx).toEqual({
        document: {
          type: 'single-step-id',
          data: { title: 'Spec 01' },
        },
        files: [],
        stepOutputs: {},
        contextVariables: {},
      });
      expect(Object.isFrozen(initialCtx)).toBe(true);
      expect(Object.isFrozen(initialCtx?.document)).toBe(true);
      expect(Object.isFrozen(initialCtx?.document.data)).toBe(true);
      expect(Object.isFrozen(initialCtx?.files)).toBe(true);
      expect(Object.isFrozen(initialCtx?.stepOutputs)).toBe(true);
      expect(Object.isFrozen(initialCtx?.contextVariables)).toBe(true);
    });

    it('folds files, stepOutputs, contextVariables, and documentDataPatch immutably across steps without mutating earlier snapshots', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'pipeline-doc',
          name: 'Pipeline Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'FiveStepPipeline' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'FiveStepPipeline',
                activitySequence: [
                  { id: 'moveStep', type: 'STEP_1', payload: {} },
                  { type: 'STEP_2_NO_FILES', payload: {} },
                  { id: 'dupStep', type: 'STEP_3_NEW_FILES', payload: {} },
                  { id: 'clearStep', type: 'STEP_4_CLEAR_FILES', payload: {} },
                  { type: 'STEP_5_FINAL', payload: {} },
                ],
              },
            ],
          },
        },
      ];

      const file1: FileLocator = {
        id: 'file-1',
        name: 'Submittal-1.pdf',
        uri: 'https://drive.google.com/file/d/file-1/view',
      };
      const file2: FileLocator = {
        id: 'file-2',
        name: 'Submittal-2.pdf',
        uri: 'https://drive.google.com/file/d/file-2/view',
      };

      const mutableOutputFiles = [file1];
      const capturedContexts: ActivityExecutionContext[] = [];

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity, context?: ActivityExecutionContext) => {
          if (context) {
            capturedContexts.push(context);
          }
          if (activity.type === 'STEP_1') {
            return {
              success: true,
              files: mutableOutputFiles,
              documentDataPatch: { patchedKey: 'v1' },
              contextVariables: { sharedVar: 'from-1', firstOnly: true },
            };
          }
          if (activity.type === 'STEP_2_NO_FILES') {
            return {
              success: true,
              contextVariables: { sharedVar: 'from-2', secondOnly: 42 },
            };
          }
          if (activity.type === 'STEP_3_NEW_FILES') {
            return {
              success: true,
              files: [file2],
            };
          }
          if (activity.type === 'STEP_4_CLEAR_FILES') {
            return {
              success: true,
              files: [],
            };
          }
          return { success: true };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        defaultEvaluator
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'pipeline-doc', data: { title: 'Initial' } },
        'onSubmit'
      );

      // Mutate original returned array after dispatch to verify shallow-copy isolation
      mutableOutputFiles.push({ id: 'mutated-extra', name: 'Bad.pdf' });

      expect(result.success).toBe(true);
      expect(capturedContexts).toHaveLength(5);

      const [ctx0, ctx1, ctx2, ctx3, ctx4] = capturedContexts;

      // Every snapshot and its collections remain frozen
      for (const ctx of capturedContexts) {
        expect(Object.isFrozen(ctx)).toBe(true);
        expect(Object.isFrozen(ctx.document)).toBe(true);
        expect(Object.isFrozen(ctx.document.data)).toBe(true);
        expect(Object.isFrozen(ctx.files)).toBe(true);
        expect(Object.isFrozen(ctx.stepOutputs)).toBe(true);
        expect(Object.isFrozen(ctx.contextVariables)).toBe(true);
      }

      // Snapshots captured at earlier steps were never mutated by later steps
      expect(ctx0.document.data).toEqual({ title: 'Initial' });
      expect(ctx0.files).toEqual([]);
      expect(ctx0.stepOutputs).toEqual({});
      expect(ctx0.contextVariables).toEqual({});

      expect(ctx1.document.data).toEqual({ title: 'Initial', patchedKey: 'v1' });
      expect(ctx1.files).toEqual([file1]);
      expect(ctx1.files).toHaveLength(1);
      expect(Object.keys(ctx1.stepOutputs)).toEqual(['moveStep']);
      expect(ctx1.contextVariables).toEqual({ sharedVar: 'from-1', firstOnly: true });

      // Step 2 omitted files -> ctx2 preserves ctx1.files unchanged
      expect(ctx2.files).toBe(ctx1.files);
      expect(ctx2.files).toEqual([file1]);
      expect(Object.keys(ctx2.stepOutputs)).toEqual(['moveStep']);
      expect(ctx2.contextVariables).toEqual({ sharedVar: 'from-2', firstOnly: true, secondOnly: 42 });

      // Step 3 returned files: [file2] -> ctx3 updates files while moveStep remains in stepOutputs
      expect(ctx3.files).toEqual([file2]);
      expect(Object.keys(ctx3.stepOutputs)).toEqual(['moveStep', 'dupStep']);
      expect(ctx3.stepOutputs.dupStep.files).toEqual([file2]);

      // Step 4 returned files: [] -> ctx4 clears files
      expect(ctx4.files).toEqual([]);
      expect(Object.keys(ctx4.stepOutputs)).toEqual(['moveStep', 'dupStep', 'clearStep']);
    });

    it('exposes stepOutputs as Context.<id> alongside Context.<var> and root <var> in Handlebars templates', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'template-chain-doc',
          name: 'Template Chain Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'ChainedTemplates' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'ChainedTemplates',
                activitySequence: [
                  {
                    id: 'moveStep',
                    type: 'MOVE_FILE',
                    payload: {
                      initialEmptyContext: '{{Context.moveStep.files.0.uri}}',
                    },
                  },
                  {
                    id: 'dupStep',
                    type: 'DUPLICATE_FILE',
                    payload: {
                      sourceUri: '{{Context.moveStep.files.0.uri}}',
                      sourceId: '{{Context.moveStep.files.0.id}}',
                      nestedCtxVar: '{{Context.folderStatus}}',
                      rootCtxVar: '{{folderStatus}}',
                      patchedTitle: '{{Document.data.resolvedTitle}}',
                    },
                  },
                ],
              },
            ],
          },
        },
      ];

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'MOVE_FILE') {
            return {
              success: true,
              files: [
                {
                  id: 'drive-file-99',
                  name: 'Submittal.pdf',
                  uri: 'https://drive.google.com/file/d/drive-file-99/view',
                },
              ],
              documentDataPatch: { resolvedTitle: 'Updated Title' },
              contextVariables: { folderStatus: 'CREATED' },
            };
          }
          return { success: true };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        new HandlebarsAdapter()
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'template-chain-doc', data: { title: 'Original' } },
        'onSubmit'
      );

      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.activities).toEqual([
        {
          id: 'moveStep',
          type: 'MOVE_FILE',
          payload: {
            initialEmptyContext: '',
          },
        },
        {
          id: 'dupStep',
          type: 'DUPLICATE_FILE',
          payload: {
            sourceUri: 'https://drive.google.com/file/d/drive-file-99/view',
            sourceId: 'drive-file-99',
            nestedCtxVar: 'CREATED',
            rootCtxVar: 'CREATED',
            patchedTitle: 'Updated Title',
          },
        },
      ]);
      expect(result.contextVariables).toEqual({ folderStatus: 'CREATED' });
    });

    it('skips recording undefined void outputs in stepOutputs and uses fallback error when output.success is false without error', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'void-and-fail-doc',
          name: 'Void and Fail Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'VoidThenFail' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'VoidThenFail',
                activitySequence: [
                  { id: 'voidStep', type: 'VOID_STEP', payload: {} },
                  { id: 'failStep', type: 'FAIL_STEP', payload: {} },
                  { type: 'NEVER_REACHED', payload: {} },
                ],
              },
            ],
          },
        },
      ];

      const capturedContexts: ActivityExecutionContext[] = [];
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity, context?: ActivityExecutionContext) => {
          if (context) capturedContexts.push(context);
          if (activity.type === 'VOID_STEP') {
            return undefined;
          }
          if (activity.type === 'FAIL_STEP') {
            return { success: false };
          }
          return { success: true };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        defaultEvaluator
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'void-and-fail-doc', data: { title: 'Test' } },
        'onSubmit'
      );

      expect(result.success).toBe(false);
      if (result.success) return;

      expect(result.errors).toEqual(['Activity execution failed for FAIL_STEP']);
      expect(capturedContexts).toHaveLength(2);
      expect(capturedContexts[1].stepOutputs).toEqual({});
    });

    it('returns failedStepId, workflowName, completed stepOutputs, completed files, and appended notices when a step returns success: false mid-workflow (#377)', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'partial-fail-doc',
          name: 'Partial Fail Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'SubmittalReceived' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'SubmittalReceived',
                activitySequence: [
                  { id: 'moveOriginal', type: 'MOVE_FILE', payload: {} },
                  { id: 'duplicateForReview', type: 'DUPLICATE_FILE', payload: {} },
                  { id: 'writeLog', type: 'WRITE_LOG', payload: {} },
                ],
              },
            ],
          },
        },
      ];

      const movedLocator: FileLocator = {
        id: 'archived-1',
        name: '071200-001-0.pdf',
        parentId: 'closed-folder',
        parentName: '07 Thermal and Moisture Protection',
        mimeType: 'application/pdf',
        uri: 'https://drive.google.com/file/d/archived-1/view',
      };

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'MOVE_FILE') {
            return {
              success: true,
              files: [movedLocator],
              contextVariables: { notices: ['First notice'], archivedId: 'archived-1' },
            };
          }
          if (activity.type === 'DUPLICATE_FILE') {
            return {
              success: false,
              error: 'Copy permission denied',
              files: [],
              contextVariables: { notices: ['Failure notice'] },
            };
          }
          return { success: true };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        defaultEvaluator
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'partial-fail-doc', data: { title: 'Test' } },
        'onSubmit'
      );

      expect(result.success).toBe(false);
      if (result.success) return;

      expect(result.errors).toEqual(['Copy permission denied']);
      expect(result.failedStepId).toBe('duplicateForReview');
      expect(result.workflowName).toBe('SubmittalReceived');
      expect(result.stepOutputs).toEqual({
        moveOriginal: {
          success: true,
          files: [movedLocator],
          contextVariables: { notices: ['First notice'], archivedId: 'archived-1' },
        },
      });
      expect(result.files).toEqual([movedLocator]);
      expect(result.contextVariables).toEqual({
        archivedId: 'archived-1',
        notices: ['First notice', 'Failure notice'],
      });
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(2);
    });

    it('catches thrown errors from dispatcher.dispatch and returns partial-failure ProcessDocumentResult without rollback (#377)', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'throw-mid-doc',
          name: 'Throw Mid Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'SubmittalReceived' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'SubmittalReceived',
                activitySequence: [
                  { id: 'moveOriginal', type: 'MOVE_FILE', payload: {} },
                  { id: 'duplicateForReview', type: 'DUPLICATE_FILE', payload: {} },
                  { id: 'writeLog', type: 'WRITE_LOG', payload: {} },
                ],
              },
            ],
          },
        },
      ];

      const movedLocator: FileLocator = {
        id: 'archived-2',
        name: '071200-002-0.pdf',
        parentId: 'closed-folder',
        uri: 'https://drive.google.com/file/d/archived-2/view',
      };

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'MOVE_FILE') {
            return {
              success: true,
              files: [movedLocator],
              contextVariables: { notices: ['Moved ok'] },
            };
          }
          if (activity.type === 'DUPLICATE_FILE') {
            throw new Error('Drive API 503 Unavailable');
          }
          return { success: true };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        defaultEvaluator
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'throw-mid-doc', data: { title: 'Test Throw' } },
        'onSubmit'
      );

      expect(result.success).toBe(false);
      if (result.success) return;

      expect(result.errors).toEqual(['Drive API 503 Unavailable']);
      expect(result.failedStepId).toBe('duplicateForReview');
      expect(result.workflowName).toBe('SubmittalReceived');
      expect(result.stepOutputs).toEqual({
        moveOriginal: {
          success: true,
          files: [movedLocator],
          contextVariables: { notices: ['Moved ok'] },
        },
      });
      expect(result.files).toEqual([movedLocator]);
      expect(result.contextVariables).toEqual({ notices: ['Moved ok'] });
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(2);
    });

    it('appends contextVariables.notices across multiple successful steps without overwriting (#377)', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'notices-doc',
          name: 'Notices Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'NoticeFlow' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'NoticeFlow',
                activitySequence: [
                  { id: 'step1', type: 'STEP_1', payload: {} },
                  { id: 'step2', type: 'STEP_2', payload: {} },
                  { id: 'step3', type: 'STEP_3', payload: {} },
                ],
              },
            ],
          },
        },
      ];

      let step3Context: ActivityExecutionContext | undefined;
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity, ctx?: ActivityExecutionContext) => {
          if (activity.type === 'STEP_1') {
            return { success: true, contextVariables: { notices: ['Notice 1'], k: 'a' } };
          }
          if (activity.type === 'STEP_2') {
            return { success: true, contextVariables: { notices: ['Notice 2'], k: 'b' } };
          }
          step3Context = ctx;
          return { success: true, contextVariables: { other: true } };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        defaultEvaluator
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'notices-doc', data: { title: 'Notices' } },
        'onSubmit'
      );

      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(step3Context?.contextVariables).toEqual({
        notices: ['Notice 1', 'Notice 2'],
        k: 'b',
      });
      expect(result.contextVariables).toEqual({
        notices: ['Notice 1', 'Notice 2'],
        k: 'b',
        other: true,
      });
    });

    it('returns workflowName, completedStepCount, ordered stepResults (including id-less steps), and excludes void/failed outputs (#382)', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'step-results-doc',
          name: 'Step Results Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'MixedStepFlow' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'MixedStepFlow',
                activitySequence: [
                  { type: 'MOVE_FILE', payload: {} }, // id-less step 1
                  { id: 'noopStep', type: 'NOOP_STEP', payload: {} }, // returns undefined
                  { id: 'writeLog', type: 'WRITE_LOG', payload: {} },
                ],
              },
            ],
          },
        },
      ];

      const movedLocator: FileLocator = {
        id: 'file-1',
        name: 'Doc.pdf',
        parentId: 'folder-1',
        uri: 'https://drive.google.com/file/d/file-1/view',
      };

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'MOVE_FILE') {
            return { success: true, files: [movedLocator] };
          }
          if (activity.type === 'NOOP_STEP') {
            return undefined;
          }
          return {
            success: true,
            contextVariables: { documentLogWrite: { rowNumber: 4, action: 'inserted' } },
          };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        defaultEvaluator
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'step-results-doc', data: { title: 'Hello' } },
        'onSubmit'
      );

      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.workflowName).toBe('MixedStepFlow');
      expect(result.completedStepCount).toBe(2);
      expect(result.stepResults).toEqual([
        {
          activityType: 'MOVE_FILE',
          output: { success: true, files: [movedLocator] },
        },
        {
          stepId: 'writeLog',
          activityType: 'WRITE_LOG',
          output: {
            success: true,
            contextVariables: { documentLogWrite: { rowNumber: 4, action: 'inserted' } },
          },
        },
      ]);
      expect('stepId' in result.stepResults![0]).toBe(false);
    });

    it('counts completedStepCount accurately and excludes failed step from outputs/stepResults when step 2 returns success: false (#382)', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'idless-fail-doc',
          name: 'Idless Fail Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'IdlessFailFlow' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'IdlessFailFlow',
                activitySequence: [
                  { type: 'MOVE_FILE', payload: {} }, // id-less step 1 succeeds
                  { id: 'writeLog', type: 'WRITE_LOG', payload: {} }, // step 2 fails
                ],
              },
            ],
          },
        },
      ];

      const movedLocator: FileLocator = {
        id: 'file-idless',
        name: 'Comm.pdf',
      };

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'MOVE_FILE') {
            return { success: true, files: [movedLocator] };
          }
          return { success: false, error: 'Log write failed' };
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        defaultEvaluator
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'idless-fail-doc', data: { title: 'Comm' } },
        'onSubmit'
      );

      expect(result.success).toBe(false);
      if (result.success) return;

      expect(result.workflowName).toBe('IdlessFailFlow');
      expect(result.failedStepId).toBe('writeLog');
      expect(result.completedStepCount).toBe(1);
      expect(result.outputs).toEqual([{ success: true, files: [movedLocator] }]);
      expect(result.stepResults).toEqual([
        {
          activityType: 'MOVE_FILE',
          output: { success: true, files: [movedLocator] },
        },
      ]);
      expect(result.data?.data).toEqual({ title: 'Comm' });
      expect(result.files).toEqual([movedLocator]);
    });

    it('preserves partial files in stepResults and files while keeping completedStepCount: 0 on Step 1 multi-file batch failure (#386)', async () => {
      const mockDocumentTypes: DocumentType[] = [
        {
          key: 'batch-fail-doc',
          name: 'Batch Fail Doc',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          },
          documentUiSchema: {
            events: {
              onSubmit: { catchAllWorkflow: 'BatchFlow' },
            },
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'BatchFlow',
                activitySequence: [
                  { id: 'moveFiles', type: 'MOVE_FILE', payload: {} },
                ],
              },
            ],
          },
        },
      ];

      const movedLocator: FileLocator = {
        id: 'moved-1',
        name: 'First.pdf',
        parentId: 'dest-folder',
        parentName: 'Destination',
        parentUri: 'https://drive.google.com/drive/folders/dest-folder',
        uri: 'https://drive.google.com/file/d/moved-1/view',
      };

      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue({
          success: false,
          error: 'Permission denied on second file',
          files: [movedLocator],
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        createCustomRegistry(mockDocumentTypes),
        defaultEvaluator
      );
      await service.initialize();

      const result = await service.processDocument(
        { type: 'batch-fail-doc', data: { title: 'Batch' } },
        'onSubmit'
      );

      expect(result.success).toBe(false);
      if (result.success) return;

      expect(result.failedStepId).toBe('moveFiles');
      expect(result.completedStepCount).toBe(0);
      expect(result.outputs).toEqual([]);
      expect(result.files).toEqual([movedLocator]);
      expect(result.stepResults).toEqual([
        {
          stepId: 'moveFiles',
          activityType: 'MOVE_FILE',
          output: {
            success: false,
            error: 'Permission denied on second file',
            files: [movedLocator],
          },
        },
      ]);
    });
  });

  describe('walkTemplates', () => {
    it('recursively finds and visits all string templates with correct dot and array index paths', () => {
      const visited: Array<{ path: string; template: string }> = [];
      const testObj = {
        title: 'Simple Title',
        nested: {
          path: '/path/{{Document.data.id}}',
          deep: {
            item: 'deep-val',
          },
        },
        list: [
          'first-item',
          {
            payload: {
              target: 'target-{{val}}',
            },
          },
        ],
        nullValue: null,
        numValue: 123,
        boolValue: true,
      };

      walkTemplates(testObj, 'root', (path, template) => {
        visited.push({ path, template });
      });

      expect(visited).toEqual([
        { path: 'root.title', template: 'Simple Title' },
        { path: 'root.nested.path', template: '/path/{{Document.data.id}}' },
        { path: 'root.nested.deep.item', template: 'deep-val' },
        { path: 'root.list[0]', template: 'first-item' },
        { path: 'root.list[1].payload.target', template: 'target-{{val}}' },
      ]);
    });

    it('gracefully handles null, undefined, or primitive root objects', () => {
      const visited: Array<{ path: string; template: string }> = [];
      walkTemplates(null, 'root', (path, template) => visited.push({ path, template }));
      walkTemplates(undefined, 'root', (path, template) => visited.push({ path, template }));
      expect(visited).toEqual([]);

      walkTemplates('direct-string', 'direct', (path, template) => visited.push({ path, template }));
      expect(visited).toEqual([{ path: 'direct', template: 'direct-string' }]);
    });
  });

  describe('validateManifestTemplates', () => {
    const createEvaluator = (): TemplateEvaluatorPort => ({
      validate: vi.fn().mockImplementation((template: string, allowedVars: string[]) => {
        const matches = Array.from(template.matchAll(/\{\{\{?\s*([a-zA-Z0-9_$.-]+)\s*\}?\}\}/g)).map((m) => m[1]);
        const allowed = new Set(allowedVars);
        const hasCatchAll = allowed.has('*');
        const wildcardPrefixes = allowedVars
          .filter((p) => p.endsWith('.*') || (p.endsWith('*') && p !== '*'))
          .map((p) => (p.endsWith('.*') ? p.slice(0, -2) : p.slice(0, -1)));
        return matches.every((v) => {
          if (hasCatchAll || allowed.has(v)) return true;
          return wildcardPrefixes.some((prefix) => v === prefix || v.startsWith(`${prefix}.`));
        });
      }),
      evaluate: vi.fn().mockImplementation((tpl: string) => tpl),
    });

    it('returns empty error array for a completely valid DocumentType manifest', () => {
      const evaluator = createEvaluator();
      const validManifest: DocumentType = {
        key: 'communication-project',
        name: 'Communication Project',
        documentSchema: {
          fields: [
            { key: 'contact', name: 'Contact', type: 'string', required: true },
            { key: 'date', name: 'Date', type: 'string', required: true },
            {
              key: 'direction',
              name: 'Direction',
              type: 'string',
              required: true,
              options: {
                source: 'direction',
                key: 'key',
                name: 'name',
              },
            },
            { key: 'description', name: 'Description', type: 'string', required: true },
          ],
          calculatedFields: [
            {
              key: 'summary',
              template: '{{date}} {{direction.key}} - {{description}}',
            },
            {
              key: 'testCalculatedField',
              template: '{{date}}-{{direction.key}}-{{contact}}-{{description}}',
            },
          ],
          identity: {
            id: '{{contact}}-{{date}}-{{direction.key}}-{{description}}',
            idDocument: '{{contact}}-{{date}}-{{direction.key}}-{{description}}',
            idGroup: '{{contact}}',
          },
          options: {
            direction: [
              { key: 'IN', name: 'Incoming' },
              { key: 'OT', name: 'Outgoing' },
            ],
          },
        },
        storageContextConfig: {
          folder: '1Admin/Communication/{{Document.data.contact}}',
          subfolder: 'Archive/{{Document.data.direction.key}}',
          deep: {
            nestedFolder: 'Deep/{{Document.calculated.summary}}',
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'OutgoingCommWorkflow',
              activitySequence: [
                {
                  type: 'LOG_DOCUMENT',
                  payload: {
                    targetPath: '{{StorageContext.folder}}/{{Document.calculated.summary}}',
                    archivePath: '{{StorageContext.subfolder}}/{{Document.calculated.testCalculatedField}}',
                    deepPath: '{{StorageContext.deep.nestedFolder}}',
                    documentId: '{{Document.id}}',
                    documentType: '{{Document.type}}',
                    schemaIdentityId: '{{documentSchema.identity.id}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(validManifest, evaluator);
      expect(errors).toEqual([]);
    });

    it('accepts templates referencing space and Document.space metadata variables', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'space-linked-type',
        name: 'Space Linked Type',
        documentSchema: {
          fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
          calculatedFields: [
            {
              key: 'spaceTitle',
              template: '{{space.name}} - {{title}}',
            },
          ],
          identity: {
            id: '{{space.id}}-{{title}}',
            idDocument: '{{space.abstractStorageId}}-{{title}}',
            idGroup: '{{space.typeId}}',
          },
        },
        storageContextConfig: {
          targetFolder: '{{Document.space.abstractStorageId}}',
          spaceName: '{{Document.space.name}}',
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'SpaceWorkflow',
              activitySequence: [
                {
                  type: 'NOTIFY_SPACE',
                  payload: {
                    spaceName: '{{Document.space.name}}',
                    spaceId: '{{Document.space.id}}',
                    spaceType: '{{Document.space.typeId}}',
                    storageId: '{{Document.space.abstractStorageId}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([]);
    });

    it('expands option properties and option tuples in base and execution variables', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'option-test',
        name: 'Option Test',
        documentSchema: {
          fields: [
            {
              key: 'category',
              name: 'Category',
              type: 'string',
              options: {
                source: 'categorySource',
                key: 'code',
                name: 'label',
              },
            },
          ],
          options: {
            categorySource: [
              { code: 'CAT_A', label: 'Category A', customTupleProp: 'extra' },
            ],
          },
          calculatedFields: [
            {
              key: 'fullLabel',
              template: '{{category.code}}-{{category.label}}-{{category.customTupleProp}}',
            },
          ],
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'W1',
              activitySequence: [
                {
                  type: 'ACT_1',
                  payload: {
                    code: '{{Document.data.category.code}}',
                    label: '{{Document.data.category.label}}',
                    customProp: '{{Document.data.category.customTupleProp}}',
                    calc: '{{Document.calculated.fullLabel}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([]);
    });

    it('recursively expands deeply nested option tuple properties in base variables', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'nested-option-test',
        name: 'Nested Option Test',
        documentSchema: {
          fields: [
            {
              key: 'department',
              name: 'Department',
              type: 'string',
              options: {
                source: 'departmentSource',
                key: 'code',
                name: 'title',
              },
            },
          ],
          options: {
            departmentSource: [
              {
                code: 'ENG',
                title: 'Engineering',
                metadata: {
                  division: {
                    id: 'DIV-10',
                    tag: 'Core',
                  },
                },
              },
            ],
          },
          calculatedFields: [
            {
              key: 'divisionTag',
              template: '{{department.metadata.division.id}}-{{department.metadata.division.tag}}',
            },
          ],
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'W1',
              activitySequence: [
                {
                  type: 'ACT_1',
                  payload: {
                    divTag: '{{Document.data.department.metadata.division.tag}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([]);
    });

    it('whitelists dynamic Context.* and Context variables in workflow activities', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'context-test',
        name: 'Context Test',
        documentSchema: {
          fields: [{ key: 'title', name: 'Title', type: 'string' }],
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'DynamicWorkflow',
              activitySequence: [
                {
                  type: 'CREATE_FOLDER',
                  payload: {
                    name: '{{Document.data.title}}',
                  },
                },
                {
                  type: 'MOVE_FILE',
                  payload: {
                    parentFolderId: '{{Context.generatedFolderId}}',
                    nestedOutput: '{{Context.stepResults.destinationPath}}',
                    fullContext: '{{Context}}',
                    validDocumentTitle: '{{Document.data.title}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([]);
    });

    it('returns exact error path for invalid calculatedFields templates', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'bad-calc',
        name: 'Bad Calc',
        documentSchema: {
          fields: [{ key: 'title', name: 'Title', type: 'string' }],
          calculatedFields: [
            {
              key: 'validCalc',
              template: '{{title}}',
            },
            {
              key: 'badCalc',
              template: '{{title}}-{{unknownField}}',
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([
        'Invalid template at "documentSchema.calculatedFields[1].template": references unknown fields or is malformed.',
      ]);
    });

    it('returns exact error path for invalid identity templates', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'bad-identity',
        name: 'Bad Identity',
        documentSchema: {
          fields: [{ key: 'contact', name: 'Contact', type: 'string' }],
          identity: {
            id: '{{contact}}',
            idDocument: '{{contact}}-{{nonExistent}}',
          },
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([
        'Invalid template at "documentSchema.identity.idDocument": references unknown fields or is malformed.',
      ]);
    });

    it('returns exact error path for invalid storageContextConfig templates', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'bad-storage',
        name: 'Bad Storage',
        documentSchema: {
          fields: [{ key: 'folderName', name: 'Folder Name', type: 'string' }],
        },
        storageContextConfig: {
          folder: '{{Document.data.folderName}}',
          subfolder: '{{Document.data.invalidStorageVar}}',
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([
        'Invalid template at "storageContextConfig.subfolder": references unknown fields or is malformed.',
      ]);
    });

    it('returns exact error path for invalid workflow activity payload templates', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'bad-workflow',
        name: 'Bad Workflow',
        documentSchema: {
          fields: [{ key: 'title', name: 'Title', type: 'string' }],
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'W1',
              activitySequence: [
                {
                  type: 'ACT_1',
                  payload: {
                    folder: '{{Document.data.unknownActivityVar}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([
        'Invalid template at "documentWorkflowConfig.workflows[0].activitySequence[0].payload.folder": references unknown fields or is malformed.',
      ]);
    });

    it('collects and returns multiple validation errors across different manifest sections', () => {
      const evaluator = createEvaluator();
      const manifest: DocumentType = {
        key: 'multi-error',
        name: 'Multi Error',
        documentSchema: {
          fields: [{ key: 'title', name: 'Title', type: 'string' }],
          calculatedFields: [
            { key: 'calc1', template: '{{missing1}}' },
          ],
          identity: {
            id: '{{missing2}}',
          },
        },
        storageContextConfig: {
          base: '{{Document.data.missing3}}',
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'W1',
              activitySequence: [
                {
                  type: 'ACT_1',
                  payload: {
                    badPayload: '{{Document.data.missing4}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, evaluator);
      expect(errors).toEqual([
        'Invalid template at "documentSchema.calculatedFields[0].template": references unknown fields or is malformed.',
        'Invalid template at "documentSchema.identity.id": references unknown fields or is malformed.',
        'Invalid template at "storageContextConfig.base": references unknown fields or is malformed.',
        'Invalid template at "documentWorkflowConfig.workflows[0].activitySequence[0].payload.badPayload": references unknown fields or is malformed.',
      ]);
    });

    it('fails when evaluator reports syntax error or malformed template', () => {
      const syntaxErrorEvaluator: TemplateEvaluatorPort = {
        validate: vi.fn().mockReturnValue(false),
        evaluate: vi.fn(),
      };
      const manifest: DocumentType = {
        key: 'malformed-template',
        name: 'Malformed Template',
        documentSchema: {
          fields: [{ key: 'title', name: 'Title', type: 'string' }],
          calculatedFields: [
            { key: 'broken', template: '{{#if title}}malformed{{/if}}' },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, syntaxErrorEvaluator);
      expect(errors).toEqual([
        'Invalid template at "documentSchema.calculatedFields[0].template": references unknown fields or is malformed.',
      ]);
    });

    it('permits Document.id, Document.type, Document.idDocument, Document.idGroup, and Document.calculated.<key> in execution variables, while rejecting Document.data.<calcField>', () => {
      const evaluator = createEvaluator();
      const manifestWithExecutionVars: DocumentType = {
        key: 'scope-creep-document',
        name: 'Scope Creep Document',
        documentSchema: {
          fields: [{ key: 'contact', name: 'Contact', type: 'string' }],
          calculatedFields: [
            { key: 'summary', template: 'Summary: {{contact}}' },
          ],
          identity: {
            id: 'ID-{{contact}}',
            idDocument: 'REC-{{contact}}',
            idGroup: 'GRP-{{contact}}',
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'W1',
              activitySequence: [
                {
                  type: 'ACT_1',
                  payload: {
                    validId: '{{Document.id}}',
                    validType: '{{Document.type}}',
                    validIdDocument: '{{Document.idDocument}}',
                    validIdGroup: '{{Document.idGroup}}',
                    validCalculated: '{{Document.calculated.summary}}',
                    invalidCalculatedUnderData: '{{Document.data.summary}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifestWithExecutionVars, evaluator);
      expect(errors).toEqual([
        'Invalid template at "documentWorkflowConfig.workflows[0].activitySequence[0].payload.invalidCalculatedUnderData": references unknown fields or is malformed.',
      ]);
    });

    describe('linkedField referential integrity validation', () => {
      it('rejects self-referencing linkedField (sourceField === field.key)', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'test-doc',
          name: 'Test Doc',
          documentSchema: {
            fields: [
              {
                key: 'specTag',
                name: 'Spec Tag',
                type: 'string',
                required: true,
                options: { source: 'specs', key: 'key' },
                linkedField: { sourceField: 'specTag', sourceProperty: 'name' },
              },
            ],
            options: {
              specs: [{ key: 'AC102', name: 'HOOK' }],
            },
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toContain('Field "specTag" has invalid linkedField: cannot reference itself.');
      });

      it('rejects linkedField pointing to non-existent sourceField', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'test-doc',
          name: 'Test Doc',
          documentSchema: {
            fields: [
              {
                key: 'specTitle',
                name: 'Spec Title',
                type: 'string',
                required: true,
                linkedField: { sourceField: 'nonExistentField', sourceProperty: 'name' },
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toContain(
          'Field "specTitle" has invalid linkedField: sourceField "nonExistentField" does not exist.'
        );
      });

      it('rejects linkedField pointing to sourceField that does not define options', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'test-doc',
          name: 'Test Doc',
          documentSchema: {
            fields: [
              {
                key: 'notes',
                name: 'Notes',
                type: 'string',
                required: false,
              },
              {
                key: 'specTitle',
                name: 'Spec Title',
                type: 'string',
                required: true,
                linkedField: { sourceField: 'notes', sourceProperty: 'name' },
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toContain(
          'Field "specTitle" has invalid linkedField: sourceField "notes" does not define options.'
        );
      });

      it('rejects linkedField when sourceProperty is missing from static option tuples', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'test-doc',
          name: 'Test Doc',
          documentSchema: {
            fields: [
              {
                key: 'specTag',
                name: 'Spec Tag',
                type: 'string',
                required: true,
                options: { source: 'specs', key: 'key' },
              },
              {
                key: 'specTitle',
                name: 'Spec Title',
                type: 'string',
                required: true,
                linkedField: { sourceField: 'specTag', sourceProperty: 'missingProp' },
              },
            ],
            options: {
              specs: [{ key: 'AC102', name: 'HOOK' }],
            },
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toContain(
          'Field "specTitle" has invalid linkedField: sourceProperty "missingProp" does not exist on sourceField "specTag" options.'
        );
      });

      it('accepts valid linkedField referencing static option tuples property or key/name', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'test-doc',
          name: 'Test Doc',
          documentSchema: {
            fields: [
              {
                key: 'specTag',
                name: 'Spec Tag',
                type: 'string',
                required: true,
                options: { source: 'specs', key: 'key' },
              },
              {
                key: 'specTitle',
                name: 'Spec Title',
                type: 'string',
                required: true,
                linkedField: { sourceField: 'specTag', sourceProperty: 'name' },
              },
            ],
            options: {
              specs: [{ key: 'AC102', name: 'HOOK' }],
            },
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toEqual([]);
      });
    });

    describe('optionSources referential integrity and template property validation', () => {
      it('rejects LookupField referencing an unknown OptionSource', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'unknown-source-doc',
          name: 'Unknown Source Doc',
          documentSchema: {
            fields: [
              {
                key: 'status',
                name: 'Status',
                type: 'string',
                required: true,
                options: { source: 'statuses', key: 'key' },
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toContain('Field "status" references unknown OptionSource "statuses".');
      });

      it('rejects duplicate source key across options and optionSources', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'dup-source-doc',
          name: 'Dup Source Doc',
          documentSchema: {
            fields: [
              {
                key: 'status',
                name: 'Status',
                type: 'string',
                required: true,
                options: { source: 'statuses', key: 'key' },
              },
            ],
            options: {
              statuses: [{ key: 'Open' }],
            },
            optionSources: {
              statuses: { provider: 'document_log', properties: ['key'] },
            },
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toContain(
          'Option source "statuses" cannot be declared in both documentSchema.options and documentSchema.optionSources.'
        );
      });

      it('rejects LookupField options.key/options.name and LinkedField.sourceProperty undeclared in OptionSource.properties', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'undeclared-prop-doc',
          name: 'Undeclared Prop Doc',
          documentSchema: {
            fields: [
              {
                key: 'specTag',
                name: 'Spec Tag',
                type: 'string',
                required: true,
                options: { source: 'specs', key: 'code', name: 'title', allowUserInput: true },
              },
              {
                key: 'specTitle',
                name: 'Spec Title',
                type: 'string',
                required: true,
                linkedField: { sourceField: 'specTag', sourceProperty: 'description' },
              },
            ],
            optionSources: {
              specs: { provider: 'document_log', properties: ['key', 'name'] },
            },
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toContain(
          'Field "specTag" options.key "code" is not declared in OptionSource "specs" properties.'
        );
        expect(errors).toContain(
          'Field "specTag" options.name "title" is not declared in OptionSource "specs" properties.'
        );
        expect(errors).toContain(
          'Field "specTitle" has invalid linkedField: sourceProperty "description" does not exist on sourceField "specTag" options.'
        );
      });

      it('allows declared OptionSource.properties in templates and LinkedField, and rejects undeclared template properties', () => {
        const evaluator = createEvaluator();
        const validManifest: DocumentType = {
          key: 'valid-option-sources-doc',
          name: 'Valid Option Sources Doc',
          documentSchema: {
            fields: [
              {
                key: 'action',
                name: 'Action',
                type: 'string',
                required: true,
                options: { source: 'actions', key: 'key', name: 'name', allowUserInput: false },
              },
              {
                key: 'specTag',
                name: 'Spec Tag',
                type: 'string',
                required: true,
                options: { source: 'specs', key: 'key', allowUserInput: true },
              },
              {
                key: 'specTitle',
                name: 'Spec Title',
                type: 'string',
                required: true,
                linkedField: { sourceField: 'specTag', sourceProperty: 'name' },
              },
            ],
            optionSources: {
              actions: { provider: 'document_log', properties: ['key', 'name', 'suffix', 'order'] },
              specs: { provider: 'document_log', properties: ['key', 'name'] },
            },
            calculatedFields: [
              { key: 'fileName', template: '{{specTag.key}}{{action.suffix}}' },
            ],
            identity: {
              id: '{{specTag.key}}-{{action.order}}',
            },
          },
        };
        expect(validateManifestTemplates(validManifest, evaluator)).toEqual([]);

        const invalidTemplateManifest: DocumentType = {
          ...validManifest,
          documentSchema: {
            ...validManifest.documentSchema,
            calculatedFields: [
              { key: 'fileName', template: '{{specTag.key}}-{{action.nonExistent}}' },
            ],
          },
        };
        const errors = validateManifestTemplates(invalidTemplateManifest, evaluator);
        expect(errors).toEqual([
          'Invalid template at "documentSchema.calculatedFields[0].template": references unknown fields or is malformed.',
        ]);
      });
    });

    describe('Activity.id and WRITE_LOG fileSourceStepId validation', () => {
      it('rejects Activity.id violating ^[A-Za-z_][A-Za-z0-9_-]*$', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'bad-activity-id',
          name: 'Bad Activity Id',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string' }],
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'W1',
                activitySequence: [
                  { id: '1bad', type: 'MOVE_FILE', payload: {} },
                  { id: 'bad.dot', type: 'MOVE_FILE', payload: {} },
                  { id: '', type: 'MOVE_FILE', payload: {} },
                ],
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toHaveLength(3);
        expect(errors[0]).toContain('documentWorkflowConfig.workflows[0].activitySequence[0].id');
        expect(errors[1]).toContain('documentWorkflowConfig.workflows[0].activitySequence[1].id');
        expect(errors[2]).toContain('documentWorkflowConfig.workflows[0].activitySequence[2].id');
      });

      it('rejects duplicate Activity.id within the same workflow.activitySequence while allowing reuse across workflows', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'dup-activity-id',
          name: 'Dup Activity Id',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string' }],
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'W1',
                activitySequence: [
                  { id: 'movePrimary', type: 'MOVE_FILE', payload: {} },
                  { id: 'movePrimary', type: 'DUPLICATE_FILE', payload: {} },
                ],
              },
              {
                name: 'W2',
                activitySequence: [
                  { id: 'movePrimary', type: 'MOVE_FILE', payload: {} },
                ],
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('documentWorkflowConfig.workflows[0].activitySequence[1].id');
        expect(errors[0]).toContain('movePrimary');
      });

      it('rejects WRITE_LOG fileSourceStepId when non-string, missing, forward-referenced, or self-referenced', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'bad-file-source',
          name: 'Bad File Source',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string' }],
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'MissingRefWorkflow',
                activitySequence: [
                  { id: 'moveFirst', type: 'MOVE_FILE', payload: {} },
                  { type: 'WRITE_LOG', payload: { fileSourceStepId: 'doesNotExist' } },
                ],
              },
              {
                name: 'ForwardAndSelfRefWorkflow',
                activitySequence: [
                  { id: 'selfLog', type: 'WRITE_LOG', payload: { fileSourceStepId: 'selfLog' } },
                  { type: 'WRITE_LOG', payload: { fileSourceStepId: 'laterStep' } },
                  { id: 'laterStep', type: 'MOVE_FILE', payload: {} },
                ],
              },
              {
                name: 'NonStringRefWorkflow',
                activitySequence: [
                  { type: 'WRITE_LOG', payload: { fileSourceStepId: 42 } },
                  { type: 'WRITE_LOG', payload: { fileSourceStepId: null } },
                ],
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toHaveLength(5);
        expect(errors[0]).toContain('workflows[0].activitySequence[1].payload.fileSourceStepId');
        expect(errors[1]).toContain('workflows[1].activitySequence[0].payload.fileSourceStepId');
        expect(errors[2]).toContain('workflows[1].activitySequence[1].payload.fileSourceStepId');
        expect(errors[3]).toContain('workflows[2].activitySequence[0].payload.fileSourceStepId');
        expect(errors[4]).toContain('workflows[2].activitySequence[1].payload.fileSourceStepId');
      });

      it('accepts WRITE_LOG with omitted fileSourceStepId or valid earlier Activity.id', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'valid-file-source',
          name: 'Valid File Source',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string' }],
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'MultiArtifactWorkflow',
                activitySequence: [
                  { id: 'move_1', type: 'MOVE_FILE', payload: {} },
                  { id: 'dup-2', type: 'DUPLICATE_FILE', payload: { uri: '{{Context.move_1.files.0.uri}}' } },
                  { type: 'WRITE_LOG', payload: { fileSourceStepId: 'move_1' } },
                  { type: 'WRITE_LOG', payload: {} },
                ],
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toEqual([]);
      });

      it('validates payload.fileSourceStepId generically across non-WRITE_LOG activity types', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'generic-file-source',
          name: 'Generic File Source',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string' }],
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'InvalidGenericStepRef',
                activitySequence: [
                  { id: 'move_1', type: 'MOVE_FILE', payload: {} },
                  { type: 'DUPLICATE_FILE', payload: { fileSourceStepId: 'missing_step' } },
                  { type: 'COPY_FILE', payload: { fileSourceStepId: 123 } },
                ],
              },
              {
                name: 'ValidGenericStepRef',
                activitySequence: [
                  { id: 'move_1', type: 'MOVE_FILE', payload: {} },
                  { type: 'DUPLICATE_FILE', payload: { fileSourceStepId: 'move_1' } },
                ],
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toHaveLength(2);
        expect(errors[0]).toContain('workflows[0].activitySequence[1].payload.fileSourceStepId');
        expect(errors[1]).toContain('workflows[0].activitySequence[2].payload.fileSourceStepId');
      });

      it('validates DUPLICATE_FILE payload.fileNamePrefix is a non-empty string when provided (#377)', () => {
        const evaluator = createEvaluator();
        const manifest: DocumentType = {
          key: 'dup-prefix-check',
          name: 'Dup Prefix Check',
          documentSchema: {
            fields: [{ key: 'title', name: 'Title', type: 'string' }],
          },
          documentWorkflowConfig: {
            workflows: [
              {
                name: 'InvalidPrefix',
                activitySequence: [
                  { id: 'move_1', type: 'MOVE_FILE', payload: {} },
                  {
                    type: 'DUPLICATE_FILE',
                    payload: { fileSourceStepId: 'move_1', fileNamePrefix: '  ' },
                  },
                ],
              },
            ],
          },
        };

        const errors = validateManifestTemplates(manifest, evaluator);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('workflows[0].activitySequence[1].payload.fileNamePrefix');
      });
    });
  });

  describe('Drive Core Exceptions', () => {
    it('DriveServiceError has correct name and inheritance', () => {
      const error = new DriveServiceError('Drive error');
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(DriveServiceError);
      expect(error.name).toBe('DriveServiceError');
      expect(error.message).toBe('Drive error');
    });

    it('AmbiguousPathSpecError inherits from DriveServiceError', () => {
      const error = new AmbiguousPathSpecError('Too many matches');
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(DriveServiceError);
      expect(error).toBeInstanceOf(AmbiguousPathSpecError);
      expect(error.name).toBe('AmbiguousPathSpecError');
      expect(error.message).toBe('Too many matches');
    });

    it('AmbiguousFileError inherits from DriveServiceError', () => {
      const error = new AmbiguousFileError('Multiple files found');
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(DriveServiceError);
      expect(error).toBeInstanceOf(AmbiguousFileError);
      expect(error.name).toBe('AmbiguousFileError');
      expect(error.message).toBe('Multiple files found');
    });

    it('FileNotFoundError inherits from DriveServiceError', () => {
      const error = new FileNotFoundError('File not found');
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(DriveServiceError);
      expect(error).toBeInstanceOf(FileNotFoundError);
      expect(error.name).toBe('FileNotFoundError');
      expect(error.message).toBe('File not found');
    });
  });

  describe('buildFieldSchema and buildDocumentTypeSchema', () => {
    it('compiles fields with allowUserInput: false into Literals or Union of Literals', () => {
      const docType: DocumentType = {
        key: 'test',
        name: 'Test',
        documentSchema: {
          fields: [
            {
              key: 'category',
              name: 'Category',
              type: 'string',
              required: true,
              options: {
                source: 'categories',
                key: 'val',
                name: 'label',
                allowUserInput: false,
              },
            },
          ],
          options: {
            categories: [
              { val: 'A', label: 'Alpha' },
              { val: 'B', label: 'Beta' },
            ],
          },
        },
      };

      const schema = buildDocumentTypeSchema(docType);
      const compiled = TypeCompiler.Compile(schema);

      expect(compiled.Check({ category: 'A' })).toBe(true);
      expect(compiled.Check({ category: 'B' })).toBe(true);
      expect(compiled.Check({ category: 'C' })).toBe(false);
    });

    it('builds optional string field via buildFieldSchema', () => {
      const fieldSchema = buildFieldSchema(
        {
          key: 'notes',
          name: 'Notes',
          type: 'string',
          required: false,
        },
        { fields: [] },
        'test'
      );

      const compiled = TypeCompiler.Compile(Type.Object({ notes: fieldSchema }));
      expect(compiled.Check({})).toBe(true);
      expect(compiled.Check({ notes: 'hello' })).toBe(true);
      expect(compiled.Check({ notes: 123 })).toBe(false);
    });

    it('builds string field with minLength and pattern via buildFieldSchema', () => {
      const fieldSchema = buildFieldSchema(
        {
          key: 'contact',
          name: 'Contact',
          type: 'string',
          required: true,
          minLength: 1,
          pattern: '^.*\\S+.*$',
        },
        { fields: [] },
        'test'
      );

      const compiled = TypeCompiler.Compile(Type.Object({ contact: fieldSchema }));
      expect(compiled.Check({ contact: 'Acme Corp' })).toBe(true);
      expect(compiled.Check({ contact: '' })).toBe(false);
      expect(compiled.Check({ contact: '   ' })).toBe(false);
      expect(compiled.Check({ contact: '\t\n ' })).toBe(false);
    });
  });

  describe('DocumentService dynamic option validation (guarded write)', () => {
    const dynamicDocType: DocumentType = {
      key: 'comm-project',
      name: 'Communication Project',
      documentSchema: {
        fields: [
          {
            key: 'title',
            name: 'Title',
            type: 'string',
            required: true,
          },
          {
            key: 'contact',
            name: 'Contact',
            type: 'string',
            required: true,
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
    };

    it('enforces validation for fields with optionSources and succeeds when valid', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([dynamicDocType]);
      const compiledRegistry = createMockCompiledRegistry(registry);
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          contact: { isValid: true },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-project',
        data: {
          title: 'Project Alpha',
          contact: 'Acme Corp',
        },
        space: {
          id: 'sp-1',
          typeId: 'projects',
          name: 'Project 1',
          abstractStorageId: 'drive-folder-123',
        },
      });

      expect(result.success).toBe(true);
      expect(dynamicValidator.validateExistence).toHaveBeenCalledWith(
        [
          {
            sourceKey: 'contactFolders',
            fieldKey: 'contact',
            valueToValidate: 'Acme Corp',
            queryId: 'contact',
            allowUserInput: true,
          },
        ],
        expect.objectContaining({
          spaceId: 'drive-folder-123',
          documentTypeKey: 'comm-project',
          formData: expect.objectContaining({
            title: 'Project Alpha',
            contact: 'Acme Corp',
          }),
        })
      );
    });

    it('returns error when option is not found', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([dynamicDocType]);
      const compiledRegistry = createMockCompiledRegistry(registry);
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          contact: { isValid: false, errorMessage: 'Option not found.' },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-project',
        data: {
          title: 'Project Alpha',
          contact: 'NonExistent Corp',
        },
        space: {
          id: 'sp-1',
          typeId: 'projects',
          name: 'Project 1',
          abstractStorageId: 'drive-folder-123',
        },
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toContain('Option not found.');
      }
    });

    it('returns error when multiple folders found with name', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([dynamicDocType]);
      const compiledRegistry = createMockCompiledRegistry(registry);
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          contact: {
            isValid: false,
            errorMessage:
              'Multiple folders found with this name. Please resolve this ambiguity in Google Drive manually.',
          },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-project',
        data: {
          title: 'Project Alpha',
          contact: 'Duplicate Corp',
        },
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toContain(
          'Multiple folders found with this name. Please resolve this ambiguity in Google Drive manually.'
        );
      }
    });

    it('skips validation when field is optional and value is omitted or empty', async () => {
      const optionalDocType: DocumentType = {
        key: 'comm-optional',
        name: 'Communication Optional',
        documentSchema: {
          fields: [
            {
              key: 'title',
              name: 'Title',
              type: 'string',
              required: true,
            },
            {
              key: 'contact',
              name: 'Contact',
              type: 'string',
              required: false,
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
            },
          },
        },
      };

      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([optionalDocType]);
      const compiledRegistry = createMockCompiledRegistry(registry);
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn(),
      };

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-optional',
        data: {
          title: 'Project Alpha',
        },
      });

      expect(result.success).toBe(true);
      expect(dynamicValidator.validateExistence).not.toHaveBeenCalled();
    });

    it('supports array values with indexed queryId for dynamic fields', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([dynamicDocType]);
      const compiledRegistry: CompiledSchemaRegistryPort = {
        initialize: vi.fn().mockResolvedValue(undefined),
        get: vi.fn().mockReturnValue({
          Check: () => true,
          Schema: () => Type.Object({}),
        }),
      };
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          contact_0: { isValid: true },
          contact_1: { isValid: false, errorMessage: 'Option not found.' },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-project',
        data: {
          title: 'Project Alpha',
          contact: ['Acme Corp', 'Missing Corp'],
        },
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toContain('Option not found.');
      }
      expect(dynamicValidator.validateExistence).toHaveBeenCalledWith(
        [
          {
            sourceKey: 'contactFolders',
            fieldKey: 'contact',
            valueToValidate: 'Acme Corp',
            queryId: 'contact_0',
            allowUserInput: true,
          },
          {
            sourceKey: 'contactFolders',
            fieldKey: 'contact',
            valueToValidate: 'Missing Corp',
            queryId: 'contact_1',
            allowUserInput: true,
          },
        ],
        expect.anything()
      );
    });

    it('formats failed DynamicValidationResult statuses using injected validationMessageFormatter', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([dynamicDocType]);
      const compiledRegistry = createMockCompiledRegistry(registry);
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          contact: {
            isValid: false,
            status: 'path_not_found',
            targetPath: '1 Admin/Communication',
          },
        }),
      };
      const mockFormatter = vi.fn().mockImplementation((status, targetPath) =>
        `Custom formatted error: ${status} at ${targetPath}`
      );

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator,
        mockFormatter
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-project',
        data: {
          title: 'Project Alpha',
          contact: 'NonExistent Corp',
        },
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toEqual([
          'Custom formatted error: path_not_found at 1 Admin/Communication',
        ]);
      }
      expect(mockFormatter).toHaveBeenCalledWith('path_not_found', '1 Admin/Communication');
    });

    it('prefers explicit result.errorMessage over validationMessageFormatter when errorMessage is present', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([dynamicDocType]);
      const compiledRegistry = createMockCompiledRegistry(registry);
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          contact: {
            isValid: false,
            status: 'error',
            errorMessage: 'Explicit legacy stub error',
          },
        }),
      };
      const mockFormatter = vi.fn().mockReturnValue('Should not be called');

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator,
        mockFormatter
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-project',
        data: {
          title: 'Project Alpha',
          contact: 'Error Corp',
        },
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toEqual(['Explicit legacy stub error']);
      }
      expect(mockFormatter).not.toHaveBeenCalled();
    });

    it('falls back to VALIDATION_TIMEOUT_MSG when status is timeout and no formatter or errorMessage is provided', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([dynamicDocType]);
      const compiledRegistry = createMockCompiledRegistry(registry);
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          contact: {
            isValid: false,
            status: 'timeout',
          },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-project',
        data: {
          title: 'Project Alpha',
          contact: 'Slow Corp',
        },
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toEqual(['Validation timed out.']);
      }
    });

    it('falls back to OPTION_NOT_FOUND_MSG when status is not timeout and no formatter or errorMessage is provided', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const registry = createCustomRegistry([dynamicDocType]);
      const compiledRegistry = createMockCompiledRegistry(registry);
      const dynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          contact: {
            isValid: false,
            status: 'path_not_found',
            targetPath: '1 Admin/Communication',
          },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        compiledRegistry,
        dynamicValidator
      );
      await service.initialize();

      const result = await service.processDocument({
        type: 'comm-project',
        data: {
          title: 'Project Alpha',
          contact: 'Missing Path Corp',
        },
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toEqual(['Option not found.']);
      }
    });

    it.each([
      { desc: 'empty string', value: '' },
      { desc: 'whitespace only', value: '   ' },
      { desc: 'newlines and tabs', value: '\t\n ' },
    ])(
      'rejects $desc contact string via compiled schema validation without calling dynamic validator',
      async ({ value }) => {
        const docTypeWithPattern: DocumentType = {
          key: 'comm-proposal',
          name: 'Communication Proposal',
          documentSchema: {
            fields: [
              {
                key: 'contact',
                name: 'Contact',
                type: 'string',
                required: true,
                minLength: 1,
                pattern: '^.*\\S+.*$',
                options: {
                  source: 'contactFolders',
                  key: 'key',
                  name: 'name',
                  allowUserInput: true,
                },
              },
            ],
            optionSources: {
              contactFolders: {
                provider: 'google_drive',
                method: 'list_folders',
                relativePath: 'Communications',
              },
            },
          },
        };

        const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
        const registry = createCustomRegistry([docTypeWithPattern]);
        const compiledRegistry = createMockCompiledRegistry(registry);
        const dynamicValidator: DocumentDynamicValidationPort = {
          validateExistence: vi.fn(),
        };

        const service = createDocumentService(
          mockDispatcher,
          registry,
          defaultEvaluator,
          compiledRegistry,
          dynamicValidator
        );
        await service.initialize();

        const result = await service.processDocument({
          type: 'comm-proposal',
          data: {
            contact: value,
          },
          space: {
            id: 'sp-1',
            typeId: 'projects',
            name: 'Project 1',
            abstractStorageId: 'drive-folder-123',
          },
        });

        expect(result.success).toBe(false);
        expect(dynamicValidator.validateExistence).not.toHaveBeenCalled();
      }
    );
  });

  describe('formatEmailPdfFileName', () => {
    it('formats a standard subject as Email - <Subject>.pdf', () => {
      const fileName = formatEmailPdfFileName('Weekly Status Update', '18c2f1a2b3c4d5e6');
      expect(fileName).toBe('Email - Weekly Status Update.pdf');
    });

    it('sanitizes illegal filesystem characters and control characters in subject', () => {
      const fileName = formatEmailPdfFileName(
        'Project Update: Q3 / Final? <Draft> *Special* | Part "A"\x00\x1f',
        '18c2f1a2b3c4d5e6'
      );
      expect(fileName).toBe(
        'Email - Project Update- Q3 - Final- -Draft- -Special- - Part -A---.pdf'
      );
    });

    it('truncates subject longer than 120 characters to exactly 120 characters', () => {
      const longSubject = 'A'.repeat(150);
      const fileName = formatEmailPdfFileName(longSubject, '18c2f1a2b3c4d5e6');
      expect(fileName).toBe(`Email - ${'A'.repeat(120)}.pdf`);
    });

    it('preserves subjects of exactly 120 characters without truncation', () => {
      const exactSubject = 'B'.repeat(120);
      const fileName = formatEmailPdfFileName(exactSubject, '18c2f1a2b3c4d5e6');
      expect(fileName).toBe(`Email - ${'B'.repeat(120)}.pdf`);
    });

    it.each([
      { desc: 'undefined', subject: undefined },
      { desc: 'empty string', subject: '' },
      { desc: 'whitespace only', subject: '   ' },
      { desc: 'tabs and newlines', subject: '\t\n ' },
      { desc: 'sanitizes to empty string', subject: '...   ...' },
    ])('falls back to Email - <sanitizedId>.pdf when subject is $desc', ({ subject }) => {
      const fileName = formatEmailPdfFileName(subject, '18c2f1a2b3c4d5e6');
      expect(fileName).toBe('Email - 18c2f1a2b3c4d5e6.pdf');
    });

    it('strips angle brackets from RFC 822 messageId in fallback filename', () => {
      const fileName = formatEmailPdfFileName(
        undefined,
        '<CABeG4=rS+123_xyz.abc@mail.gmail.com>'
      );
      expect(fileName).toBe('Email - CABeG4=rS+123_xyz.abc@mail.gmail.com.pdf');
    });

    it('sanitizes illegal filesystem characters within fallback messageId', () => {
      const fileName = formatEmailPdfFileName(
        '',
        '<msg/id:456*test|draft?val>'
      );
      expect(fileName).toBe('Email - msg-id-456-test-draft-val.pdf');
    });
  });

  describe('DocumentService.validateDocument', () => {
    const testDocType: DocumentType = {
      key: 'test-doc',
      name: 'Test Document',
      documentSchema: {
        fields: [
          {
            key: 'title',
            name: 'Title',
            type: 'string',
            required: true,
          },
          {
            key: 'vendor',
            name: 'Vendor',
            type: 'string',
            options: {
              source: 'vendors',
              key: 'id',
              name: 'name',
              allowUserInput: true,
            },
          },
        ],
        optionSources: {
          vendors: {
            provider: 'google_drive',
            relativePath: 'Vendors',
          },
        },
      },
    };

    it('returns success: true when document data matches compiled schema and dynamic validator passes', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([testDocType]);
      const mockDynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          vendor: { isValid: true },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator,
        undefined,
        mockDynamicValidator
      );
      await service.initialize();

      const doc: DocumentModel = {
        type: 'test-doc',
        data: {
          title: 'Quarterly Report',
          vendor: 'Acme Corp',
        },
        space: {
          id: 'sp-1',
          name: 'Space 1',
          typeId: 'projects',
          abstractStorageId: 'drive-folder-123',
        },
      };

      const result = await service.validateDocument(doc);
      expect(result.success).toBe(true);
      expect(result.errors).toBeUndefined();
      expect(mockDynamicValidator.validateExistence).toHaveBeenCalledTimes(1);
    });

    it('returns error when document type is unknown', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([testDocType]);

      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator
      );
      await service.initialize();

      const doc: DocumentModel = {
        type: 'non-existent-type',
        data: { title: 'Report' },
      };

      const result = await service.validateDocument(doc);
      expect(result.success).toBe(false);
      expect(result.errors).toEqual(['Unknown document type: non-existent-type']);
    });

    it('returns error when document data violates compiled schema', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([testDocType]);

      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator
      );
      await service.initialize();

      const doc: DocumentModel = {
        type: 'test-doc',
        data: {
          // Missing required 'title'
        },
      };

      const result = await service.validateDocument(doc);
      expect(result.success).toBe(false);
      expect(result.errors).toBeDefined();
      expect(result.errors!.length).toBeGreaterThan(0);
    });

    it('returns errors when dynamic validator returns invalid or timeout', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([testDocType]);
      const mockDynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockResolvedValue({
          vendor: { isValid: false, errorMessage: 'Vendor does not exist' },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator,
        undefined,
        mockDynamicValidator
      );
      await service.initialize();

      const doc: DocumentModel = {
        type: 'test-doc',
        data: {
          title: 'Report',
          vendor: 'Bad Vendor',
        },
      };

      const result = await service.validateDocument(doc);
      expect(result.success).toBe(false);
      expect(result.errors).toEqual(['Vendor does not exist']);
    });

    it('rejects invalid restricted dynamic LookupField values and skips validation for blank optional dynamic fields', async () => {
      const restrictedDocType: DocumentType = {
        key: 'restricted-dyn-doc',
        name: 'Restricted Dynamic Doc',
        documentSchema: {
          fields: [
            {
              key: 'action',
              name: 'Action',
              type: 'string',
              required: true,
              options: { source: 'actions', key: 'key', name: 'name' },
            },
            {
              key: 'relatedTag',
              name: 'Related Tag',
              type: 'string',
              required: false,
              options: { source: 'specs', key: 'key', allowUserInput: true },
            },
          ],
          optionSources: {
            actions: { provider: 'document_log', properties: ['key', 'name', 'suffix', 'order'] },
            specs: { provider: 'document_log', properties: ['key', 'name'] },
          },
        },
      };

      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([restrictedDocType]);
      const mockDynamicValidator: DocumentDynamicValidationPort = {
        validateExistence: vi.fn().mockImplementation(async (queries) => {
          const out: Record<string, { isValid: boolean; status: 'valid' | 'option_not_found' }> = {};
          for (const q of queries) {
            out[q.queryId] =
              q.valueToValidate === 'REC'
                ? { isValid: true, status: 'valid' }
                : { isValid: false, status: 'option_not_found' };
          }
          return out;
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator,
        undefined,
        mockDynamicValidator
      );
      await service.initialize();

      const validWithBlankOptional: DocumentModel = {
        type: 'restricted-dyn-doc',
        space: { id: 'sp-1', name: 'Space 1', typeId: 'projects', abstractStorageId: 'drive-1' },
        data: { action: 'REC', relatedTag: '' },
      };
      const validRes = await service.validateDocument(validWithBlankOptional);
      expect(validRes.success).toBe(true);
      expect(mockDynamicValidator.validateExistence).toHaveBeenCalledWith(
        [
          {
            sourceKey: 'actions',
            fieldKey: 'action',
            valueToValidate: 'REC',
            queryId: 'action',
          },
        ],
        expect.objectContaining({
          spaceId: 'drive-1',
          space: validWithBlankOptional.space,
          documentTypeKey: 'restricted-dyn-doc',
        })
      );

      const invalidRes = await service.validateDocument({
        type: 'restricted-dyn-doc',
        space: { id: 'sp-1', name: 'Space 1', typeId: 'projects', abstractStorageId: 'drive-1' },
        data: { action: 'BOGUS' },
      });
      expect(invalidRes.success).toBe(false);
      expect(invalidRes.errors).toEqual(['Option not found.']);
    });

    describe('linked-field source validation via CompiledSchemaRegistry.getFieldValidator', () => {
      const linkedDynamicDocType: DocumentType = {
        key: 'linked-dyn-doc',
        name: 'Linked Dynamic Doc',
        documentSchema: {
          fields: [
            {
              key: 'specTag',
              name: 'Spec Tag',
              type: 'string',
              required: true,
              pattern: '^[A-Z]{2}\\d{3}$',
              options: { source: 'specs', key: 'key', name: 'name', allowUserInput: false },
            },
            {
              key: 'specTitle',
              name: 'Spec Title',
              type: 'string',
              required: true,
              linkedField: { sourceField: 'specTag', sourceProperty: 'name' },
            },
          ],
          optionSources: {
            specs: { provider: 'document_log', properties: ['key', 'name'] },
          },
        },
      };

      const createSpecDynamicValidator = (): DocumentDynamicValidationPort => ({
        validateExistence: vi.fn().mockResolvedValue({
          specTag: {
            isValid: true,
            status: 'valid',
            matchedTuple: { key: 'AC102', name: 'Acoustic Panel' },
          },
        }),
      });

      it('uses CompiledSchemaRegistry.getFieldValidator for dynamic linked-field source validation when available', async () => {
        const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
        const customRegistry = createCustomRegistry([linkedDynamicDocType]);
        const compiledRegistry = new CompiledSchemaRegistry(customRegistry);
        const getFieldValidatorSpy = vi.spyOn(compiledRegistry, 'getFieldValidator');
        const mockDynamicValidator = createSpecDynamicValidator();

        const service = createDocumentService(
          mockDispatcher,
          customRegistry,
          defaultEvaluator,
          compiledRegistry,
          mockDynamicValidator
        );
        await service.initialize();

        const validResult = await service.validateDocument({
          type: 'linked-dyn-doc',
          data: { specTag: 'AC102' },
        });
        expect(validResult.success).toBe(true);
        expect(getFieldValidatorSpy).toHaveBeenCalledWith('linked-dyn-doc', 'specTag');
        expect(mockDynamicValidator.validateExistence).toHaveBeenCalledTimes(1);

        const invalidResult = await service.validateDocument({
          type: 'linked-dyn-doc',
          data: { specTag: 'bad' },
        });
        expect(invalidResult.success).toBe(false);
        expect(getFieldValidatorSpy).toHaveBeenCalledTimes(2);
        expect(mockDynamicValidator.validateExistence).toHaveBeenCalledTimes(1);
      });

      it('delegates directly to the validator returned by getFieldValidator rather than rebuilding via buildFieldSchema', async () => {
        const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
        const customRegistry = createCustomRegistry([linkedDynamicDocType]);
        const compiledDocSchema = TypeCompiler.Compile(buildDocumentTypeSchema(linkedDynamicDocType));
        const customFieldCheck = vi.fn().mockReturnValue(false);
        const mockCompiledRegistry: CompiledSchemaRegistryPort = {
          initialize: vi.fn().mockResolvedValue(undefined),
          get: vi.fn().mockReturnValue(compiledDocSchema),
          getFieldValidator: vi.fn().mockReturnValue({
            Check: customFieldCheck,
          } as unknown as ReturnType<CompiledSchemaRegistryPort['get']>),
        };
        const mockDynamicValidator = createSpecDynamicValidator();

        const service = createDocumentService(
          mockDispatcher,
          customRegistry,
          defaultEvaluator,
          mockCompiledRegistry,
          mockDynamicValidator
        );
        await service.initialize();

        // Even though 'AC102' matches buildFieldSchema, the injected field validator rejects it
        // before pre-querying, causing derived specTitle to stay missing in compiledDocSchema check.
        const result = await service.validateDocument({
          type: 'linked-dyn-doc',
          data: { specTag: 'AC102' },
        });
        expect(result.success).toBe(false);
        expect(customFieldCheck).toHaveBeenCalledWith('AC102');
        expect(mockDynamicValidator.validateExistence).not.toHaveBeenCalled();
      });

      it('falls back to Value.Check(buildFieldSchema(...)) when getFieldValidator is omitted on CompiledSchemaRegistryPort', async () => {
        const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
        const customRegistry = createCustomRegistry([linkedDynamicDocType]);
        const compiledRegistryWithoutFieldMethod = createMockCompiledRegistry(customRegistry);
        expect(compiledRegistryWithoutFieldMethod.getFieldValidator).toBeUndefined();
        const mockDynamicValidator = createSpecDynamicValidator();

        const service = createDocumentService(
          mockDispatcher,
          customRegistry,
          defaultEvaluator,
          compiledRegistryWithoutFieldMethod,
          mockDynamicValidator
        );
        await service.initialize();

        const validResult = await service.validateDocument({
          type: 'linked-dyn-doc',
          data: { specTag: 'AC102' },
        });
        expect(validResult.success).toBe(true);
        expect(mockDynamicValidator.validateExistence).toHaveBeenCalledTimes(1);

        const invalidResult = await service.validateDocument({
          type: 'linked-dyn-doc',
          data: { specTag: 'bad' },
        });
        expect(invalidResult.success).toBe(false);
        expect(mockDynamicValidator.validateExistence).toHaveBeenCalledTimes(1);
      });

      it('falls back to Value.Check(buildFieldSchema(...)) when getFieldValidator returns undefined (uninitialized)', async () => {
        const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
        const customRegistry = createCustomRegistry([linkedDynamicDocType]);
        const compiledDocSchema = TypeCompiler.Compile(buildDocumentTypeSchema(linkedDynamicDocType));
        const uninitializedFieldRegistry = new CompiledSchemaRegistry(customRegistry);
        const mockCompiledRegistry: CompiledSchemaRegistryPort = {
          initialize: vi.fn().mockResolvedValue(undefined),
          get: vi.fn().mockReturnValue(compiledDocSchema),
          getFieldValidator: (docTypeKey, fieldKey) =>
            uninitializedFieldRegistry.getFieldValidator(docTypeKey, fieldKey),
        };
        const mockDynamicValidator = createSpecDynamicValidator();

        const service = createDocumentService(
          mockDispatcher,
          customRegistry,
          defaultEvaluator,
          mockCompiledRegistry,
          mockDynamicValidator
        );
        await service.initialize();

        const validResult = await service.validateDocument({
          type: 'linked-dyn-doc',
          data: { specTag: 'AC102' },
        });
        expect(validResult.success).toBe(true);
        expect(mockDynamicValidator.validateExistence).toHaveBeenCalledTimes(1);

        const invalidResult = await service.validateDocument({
          type: 'linked-dyn-doc',
          data: { specTag: 'bad' },
        });
        expect(invalidResult.success).toBe(false);
        expect(mockDynamicValidator.validateExistence).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('Submittal Arch (submittal-arch) DocumentType filing and validation', () => {
    const submittalArchPath = path.resolve(__dirname, '../../../assets/document-types/submittal-arch.json');
    const submittalArchSchema: DocumentType = JSON.parse(fs.readFileSync(submittalArchPath, 'utf-8'));
    const handlebarsEvaluator = new HandlebarsAdapter();

    const createSubmittalArchOptionTablePort = (): DocumentOptionTablePort => ({
      resolveOptionTables: async (sourceKeys) => {
        const out: Record<string, DocumentOptionTableResolution> = {};
        for (const key of sourceKeys) {
          if (key === 'csiDivisions') {
            out[key] = {
              status: 'ready',
              tuples: [
                { key: '01', folder: '01 General Requirements' },
                { key: '07', folder: '07 Thermal and Moisture Protection' },
                { key: '08', folder: '08 Openings' },
              ],
            };
          } else {
            out[key] = { status: 'empty', tuples: [] };
          }
        }
        return out;
      },
    });

    const createSubmittalArchDynamicValidator = (): DocumentDynamicValidationPort => {
      const statusTuples: Array<Record<string, unknown>> = [
        { key: 'Open' },
        { key: 'Waiting' },
        { key: 'Closed' },
      ];
      const actionTuples: Array<Record<string, unknown>> = [
        { key: 'REC', name: 'Received', suffix: '', order: '1' },
        { key: 'REF', name: 'Referred', suffix: '_REF', order: '2' },
      ];
      const contactTuples: Array<Record<string, unknown>> = [
        { key: 'INC', name: 'INC Architecture and Design' },
        { key: 'PMG', name: 'Pavarini McGovern' },
        { key: 'FXC', name: 'FX Collaborative' },
      ];

      return {
        validateExistence: async (queries) => {
          const out: Record<
            string,
            {
              isValid: boolean;
              status: 'valid' | 'option_not_found';
              matchedTuple?: Record<string, unknown>;
              errorMessage?: string;
            }
          > = {};
          for (const query of queries) {
            const tuples =
              query.sourceKey === 'statuses'
                ? statusTuples
                : query.sourceKey === 'actions'
                  ? actionTuples
                  : contactTuples;
            const norm = query.valueToValidate.trim().toLowerCase();
            const match = tuples.find(
              (t) =>
                String(t.key ?? '').toLowerCase() === norm ||
                (query.sourceKey !== 'statuses' && String(t.name ?? '').toLowerCase() === norm)
            );
            if (match) {
              out[query.queryId] = { isValid: true, status: 'valid', matchedTuple: match };
            } else if (query.allowUserInput) {
              out[query.queryId] = { isValid: true, status: 'valid' };
            } else {
              out[query.queryId] = {
                isValid: false,
                status: 'option_not_found',
                errorMessage: `/${query.fieldKey ?? query.queryId}: Value "${query.valueToValidate}" is not a valid option for "${query.sourceKey}".`,
              };
            }
          }
          return out;
        },
      };
    };

    it('passes DocumentTypeSchema validation and manifest template validation', () => {
      expect(Value.Check(DocumentTypeSchema, submittalArchSchema)).toBe(true);
      const errors = validateManifestTemplates(submittalArchSchema, handlebarsEvaluator);
      expect(errors).toEqual([]);
    });

    it('files Submittal Arch document successfully with display names and preserves leading zeros', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry = createCustomRegistry([submittalArchSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        createSubmittalArchDynamicValidator(),
        undefined,
        undefined,
        createSubmittalArchOptionTablePort(),
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const inputDoc: Document = {
        type: 'submittal-arch',
        data: {
          status: 'Open',
          section: '071200',
          number: '001',
          revision: '1',
          title: 'Built-up Bituminous Waterproofing',
          date: '261102',
          contact: 'Pavarini McGovern',
          action: 'Received',
          notes: 'Initial submittal submission',
        },
        space: {
          id: 'proj-001',
          name: '123 Main Street',
          typeId: 'projects',
          abstractStorageId: 'drive-folder-root',
        },
      };

      const result = await service.processDocument(inputDoc, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      // Base fields preserved and resolved
      expect(result.data.data.section).toBe('071200');
      expect(result.data.data.number).toBe('001');
      expect(result.data.data.revision).toBe('1');
      expect(result.data.data.title).toBe('Built-up Bituminous Waterproofing');
      expect(result.data.data.date).toBe('261102');
      expect(result.data.data.notes).toBe('Initial submittal submission');

      // Lookup fields resolved to full tuples via display name matching
      expect(result.data.data.status).toEqual({ key: 'Open' });
      expect(result.data.data.contact).toEqual({
        key: 'PMG',
        name: 'Pavarini McGovern',
      });
      expect(result.data.data.action).toEqual({
        key: 'REC',
        name: 'Received',
        suffix: '',
        order: '1',
      });

      // Calculated fields strictly under Document.calculated
      expect(result.data.calculated).toBeDefined();
      expect(result.data.calculated?.link).toBe('-');
      expect(result.data.calculated?.fileName).toBe(
        '071200-001-1 Built-up Bituminous Waterproofing - 261102 PMG'
      );
      expect(result.data.calculated?.name).toBe('071200-001-1 Built-up Bituminous Waterproofing');
      // Calculated number differs from base number: '071200-001-1' vs '001'
      expect(result.data.calculated?.number).toBe('071200-001-1');
      expect(result.data.data.number).toBe('001');
      expect(result.data.calculated?.contactChain).toBe('PMG');
      expect(result.data.calculated?.csiDivisionFolder).toBe(
        '07 Thermal and Moisture Protection'
      );

      // Identity properties
      expect(result.data.idGroup).toBe('071200-001');
      expect(result.data.idDocument).toBe('071200-001-1');
      expect(result.data.id).toBe('071200-001-1-261102-1-PMG');

      // Dispatched activities: SubmittalReceived (MOVE_FILE -> DUPLICATE_FILE -> INSERT_PAGES -> WRITE_LOG)
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(4);
      const dispatchedActivity = vi.mocked(mockDispatcher.dispatch).mock.calls[0][0];
      expect(dispatchedActivity.id).toBe('moveOriginal');
      expect(dispatchedActivity.type).toBe('MOVE_FILE');
      expect(dispatchedActivity.payload).toEqual({
        rootStorageId: 'drive-folder-root',
        parentPath: '6 Construction',
        folderName: 'Submittals/Closed/07 Thermal and Moisture Protection',
        fileName: '071200-001-1 Built-up Bituminous Waterproofing - 261102 PMG',
      });
      const dupActivity = vi.mocked(mockDispatcher.dispatch).mock.calls[1][0];
      expect(dupActivity.id).toBe('duplicateForReview');
      expect(dupActivity.type).toBe('DUPLICATE_FILE');
      expect(dupActivity.payload).toEqual({
        fileSourceStepId: 'moveOriginal',
        rootStorageId: 'drive-folder-root',
        parentPath: '6 Construction',
        folderName: 'Submittals',
        fileName: '071200-001-1 Built-up Bituminous Waterproofing - 261102 PMG',
        fileNamePrefix: '_',
      });
      const insertActivity = vi.mocked(mockDispatcher.dispatch).mock.calls[2][0];
      expect(insertActivity.id).toBe('insertCoverSheet');
      expect(insertActivity.type).toBe('INSERT_PAGES');
      expect(insertActivity.payload).toEqual({
        fileSourceStepId: 'duplicateForReview',
        templateKey: 'submittalCoverSheet',
        position: 'start',
        sourcePages: [1],
        fillForm: true,
        onUnmodifiableTarget: {
          strategy: 'createSiblingPdf',
          fileName: '_071200-001-1 Built-up Bituminous Waterproofing - 261102 PMG Transmittal.pdf',
        },
      });
      const writeLogActivity = vi.mocked(mockDispatcher.dispatch).mock.calls[3][0];
      expect(writeLogActivity.id).toBe('writeLog');
      expect(writeLogActivity.type).toBe('WRITE_LOG');
      expect(writeLogActivity.payload).toEqual({ fileSourceStepId: 'moveOriginal' });
    });

    it('files Submittal Arch matching key directly and action with suffix', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry = createCustomRegistry([submittalArchSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        createSubmittalArchDynamicValidator(),
        undefined,
        undefined,
        createSubmittalArchOptionTablePort(),
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const inputDoc: Document = {
        type: 'submittal-arch',
        data: {
          status: 'Waiting',
          section: '071200',
          number: '002',
          revision: '0',
          title: 'Dampproofing',
          date: '261103',
          contact: 'FXC',
          action: 'REF',
        },
        space: {
          id: 'proj-001',
          name: '123 Main Street',
          typeId: 'projects',
          abstractStorageId: 'drive-folder-root',
        },
      };

      const result = await service.processDocument(inputDoc, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.data.data.action).toEqual({
        key: 'REF',
        name: 'Referred',
        suffix: '_REF',
        order: '2',
      });
      expect(result.data.data.contact).toEqual({
        key: 'FXC',
        name: 'FX Collaborative',
      });
      expect(result.data.calculated?.fileName).toBe('071200-002-0 Dampproofing - 261103 FXC_REF');
      expect(result.data.id).toBe('071200-002-0-261103-2-FXC');
    });

    it('accepts custom contact input for Submittal Arch when allowUserInput is true', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry = createCustomRegistry([submittalArchSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        createSubmittalArchDynamicValidator(),
        undefined,
        undefined,
        createSubmittalArchOptionTablePort(),
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const inputDoc: Document = {
        type: 'submittal-arch',
        data: {
          status: 'Open',
          section: '081100',
          number: '010',
          revision: 'A',
          title: 'Metal Doors',
          date: '261104',
          contact: 'Steel Door Solutions Inc',
          action: 'REC',
        },
        space: {
          id: 'proj-001',
          name: '123 Main Street',
          typeId: 'projects',
          abstractStorageId: 'drive-folder-root',
        },
      };

      const result = await service.processDocument(inputDoc, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.data.data.contact).toEqual({
        key: 'Steel Door Solutions Inc',
        name: 'Steel Door Solutions Inc',
      });
      expect(result.data.calculated?.contactChain).toBe('Steel Door Solutions Inc');
      expect(result.data.calculated?.fileName).toBe(
        '081100-010-A Metal Doors - 261104 Steel Door Solutions Inc'
      );
    });

    it('rejects invalid section pattern (non-6-digits)', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([submittalArchSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        undefined,
        undefined,
        undefined,
        createSubmittalArchOptionTablePort(),
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const invalidSections = ['71200', '0712001', '07120A', 'abcdef', ''];
      for (const section of invalidSections) {
        const inputDoc: Document = {
          type: 'submittal-arch',
          data: {
            status: 'Open',
            section,
            number: '001',
            revision: '1',
            title: 'Waterproofing',
            date: '261102',
            contact: 'PMG',
            action: 'REC',
          },
        };
        const result = await service.processDocument(inputDoc, 'onSubmit');
        expect(result.success).toBe(false);
        if (!result.success) {
          expect(result.errors.some((err) => err.includes('/section:'))).toBe(true);
        }
      }
    });

    it('rejects invalid number pattern (<3 digits or non-digits) and accepts 3+ digits (#317)', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([submittalArchSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        undefined,
        undefined,
        undefined,
        createSubmittalArchOptionTablePort(),
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const invalidNumbers = ['1', '01', '00A', 'abc', ''];
      for (const number of invalidNumbers) {
        const inputDoc: Document = {
          type: 'submittal-arch',
          data: {
            status: 'Open',
            section: '071200',
            number,
            revision: '1',
            title: 'Waterproofing',
            date: '261102',
            contact: 'PMG',
            action: 'REC',
          },
        };
        const result = await service.processDocument(inputDoc, 'onSubmit');
        expect(result.success).toBe(false);
        if (!result.success) {
          expect(result.errors.some((err) => err.includes('/number:'))).toBe(true);
        }
      }

      for (const validNumber of ['001', '0001', '1042']) {
        const validDoc: Document = {
          type: 'submittal-arch',
          data: {
            status: 'Open',
            section: '071200',
            number: validNumber,
            revision: '1',
            title: 'Waterproofing',
            date: '261102',
            contact: 'PMG',
            action: 'REC',
          },
        };
        const result = await service.processDocument(validDoc, 'onSubmit');
        expect(result.success).toBe(true);
      }
    });

    it('rejects invalid dynamic action and status choices', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([submittalArchSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator,
        undefined,
        createSubmittalArchDynamicValidator()
      );
      await service.initialize();

      // Invalid action
      const invalidActionDoc: Document = {
        type: 'submittal-arch',
        data: {
          status: 'Open',
          section: '071200',
          number: '001',
          revision: '1',
          title: 'Waterproofing',
          date: '261102',
          contact: 'PMG',
          action: 'INVALID_ACTION',
        },
      };
      const actionResult = await service.processDocument(invalidActionDoc, 'onSubmit');
      expect(actionResult.success).toBe(false);
      if (!actionResult.success) {
        expect(actionResult.errors.some((err) => err.includes('/action:'))).toBe(true);
      }

      // Invalid status
      const invalidStatusDoc: Document = {
        type: 'submittal-arch',
        data: {
          status: 'InProgress',
          section: '071200',
          number: '001',
          revision: '1',
          title: 'Waterproofing',
          date: '261102',
          contact: 'PMG',
          action: 'REC',
        },
      };
      const statusResult = await service.processDocument(invalidStatusDoc, 'onSubmit');
      expect(statusResult.success).toBe(false);
      if (!statusResult.success) {
        expect(statusResult.errors.some((err) => err.includes('/status:'))).toBe(true);
      }
    });
  });

  describe('Submittal FF&E (submittal-ffe) DocumentType filing and validation', () => {
    const submittalFfePath = path.resolve(__dirname, '../../../assets/document-types/submittal-ffe.json');
    const submittalFfeSchema: DocumentType = JSON.parse(fs.readFileSync(submittalFfePath, 'utf-8'));
    const handlebarsEvaluator = new HandlebarsAdapter();

    const createSubmittalFfeDynamicValidator = (): DocumentDynamicValidationPort => {
      const tuplesBySource: Record<string, Array<Record<string, unknown>>> = {
        statuses: [{ key: 'Open' }, { key: 'Waiting' }, { key: 'Closed' }],
        actions: [
          { key: 'REC', name: 'Received', suffix: '', order: '1' },
          { key: 'REF', name: 'Referred', suffix: '_REF', order: '2' },
        ],
        contacts: [
          { key: 'INC', name: 'INC Architecture & Design' },
          { key: 'BW', name: 'Benjamin West' },
        ],
        vendors: [
          { key: 'BM', name: 'Berman Falk' },
          { key: 'AL', name: 'Ashley Lighting' },
        ],
        specs: [
          { key: 'AC102', name: 'HOOK' },
          { key: 'CG104', name: 'BED - KING' },
          { key: 'BLANK-TAG', name: '' },
        ],
      };

      return {
        validateExistence: async (queries) => {
          const out: Record<
            string,
            {
              isValid: boolean;
              status: 'valid' | 'option_not_found';
              matchedTuple?: Record<string, unknown>;
              errorMessage?: string;
            }
          > = {};
          for (const query of queries) {
            const tuples = tuplesBySource[query.sourceKey] ?? [];
            const norm = query.valueToValidate.trim().toLowerCase();
            const match = tuples.find(
              (t) =>
                String(t.key ?? '').toLowerCase() === norm ||
                (query.sourceKey !== 'statuses' &&
                  query.sourceKey !== 'specs' &&
                  String(t.name ?? '').toLowerCase() === norm)
            );
            if (match) {
              out[query.queryId] = { isValid: true, status: 'valid', matchedTuple: match };
            } else if (query.allowUserInput) {
              out[query.queryId] = { isValid: true, status: 'valid' };
            } else {
              out[query.queryId] = {
                isValid: false,
                status: 'option_not_found',
                errorMessage: `/${query.fieldKey ?? query.queryId}: Value "${query.valueToValidate}" is not a valid option for "${query.sourceKey}".`,
              };
            }
          }
          return out;
        },
      };
    };

    it('passes DocumentTypeSchema validation and manifest template validation', () => {
      expect(Value.Check(DocumentTypeSchema, submittalFfeSchema)).toBe(true);
      const errors = validateManifestTemplates(submittalFfeSchema, handlebarsEvaluator);
      expect(errors).toEqual([]);
    });

    it('files Submittal FF&E document successfully with option enrichment, blank relatedTag omission, calculated fields, identity, and MOVE_FILE', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry = createCustomRegistry([submittalFfeSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        createSubmittalFfeDynamicValidator(),
        undefined,
        undefined,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const inputDoc: Document = {
        type: 'submittal-ffe',
        data: {
          status: 'Open',
          specTag: 'AC102',
          relatedTag: '',
          revision: 'A',
          specTitle: 'HOOK',
          vendor: 'Berman Falk',
          date: '261102',
          contact: 'Benjamin West',
          action: 'Referred',
          notes: 'FF&E hook sample',
        },
        space: {
          id: 'proj-001',
          name: '123 Main Street',
          typeId: 'projects',
          abstractStorageId: 'drive-folder-root',
        },
      };

      const result = await service.processDocument(inputDoc, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      // Base fields
      expect(result.data.data.revision).toBe('A');
      expect(result.data.data.specTitle).toBe('HOOK');
      expect(result.data.data.date).toBe('261102');
      expect(result.data.data.notes).toBe('FF&E hook sample');

      // Blank optional lookup field omitted
      expect(result.data.data).not.toHaveProperty('relatedTag');

      // Lookup fields resolved to full tuples
      expect(result.data.data.status).toEqual({ key: 'Open' });
      expect(result.data.data.specTag).toEqual({ key: 'AC102', name: 'HOOK' });
      expect(result.data.data.vendor).toEqual({
        key: 'BM',
        name: 'Berman Falk',
      });
      expect(result.data.data.contact).toEqual({
        key: 'BW',
        name: 'Benjamin West',
      });
      expect(result.data.data.action).toEqual({
        key: 'REF',
        name: 'Referred',
        suffix: '_REF',
        order: '2',
      });

      // Calculated fields strictly under Document.calculated
      expect(result.data.calculated).toBeDefined();
      expect(result.data.calculated?.link).toBe('-');
      expect(result.data.calculated?.fileName).toBe('AC102-A Berman Falk - 261102 BW_REF');
      expect(result.data.calculated?.name).toBe('AC102-A Berman Falk');
      expect(result.data.calculated?.number).toBe('AC102-A');
      expect(result.data.calculated?.contactChain).toBe('BW');
      expect(result.data.calculated?.specTagGroup).toBe('AC');

      // Identity properties
      expect(result.data.idGroup).toBe('AC102');
      expect(result.data.idDocument).toBe('AC102-A');
      expect(result.data.id).toBe('AC102-A-261102-2-BW');

      // Dispatched activities: MOVE_FILE (moveOriginal) followed by WRITE_LOG (writeLog)
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(2);
      const dispatchedActivity = vi.mocked(mockDispatcher.dispatch).mock.calls[0][0];
      expect(dispatchedActivity.id).toBe('moveOriginal');
      expect(dispatchedActivity.type).toBe('MOVE_FILE');
      expect(dispatchedActivity.payload).toEqual({
        rootStorageId: 'drive-folder-root',
        parentPath: '3 FFE',
        folderName: '05 Submittals/Closed/AC/AC102',
        fileName: 'AC102-A Berman Falk - 261102 BW_REF',
      });
      const writeLogActivity = vi.mocked(mockDispatcher.dispatch).mock.calls[1][0];
      expect(writeLogActivity.id).toBe('writeLog');
      expect(writeLogActivity.type).toBe('WRITE_LOG');
      expect(writeLogActivity.payload).toEqual({});
    });

    it('files Submittal FF&E with populated relatedTag and default action REC', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry = createCustomRegistry([submittalFfeSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        createSubmittalFfeDynamicValidator(),
        undefined,
        undefined,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const inputDoc: Document = {
        type: 'submittal-ffe',
        data: {
          status: 'Open',
          specTag: 'AC102',
          relatedTag: 'CG104',
          revision: '0',
          specTitle: 'HOOK',
          vendor: 'BM',
          date: '261102',
          contact: 'INC',
          action: 'REC',
        },
        space: {
          id: 'proj-001',
          name: '123 Main Street',
          typeId: 'projects',
          abstractStorageId: 'drive-folder-root',
        },
      };

      const result = await service.processDocument(inputDoc, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.data.data.relatedTag).toEqual({ key: 'CG104', name: 'BED - KING' });
      expect(result.data.calculated?.fileName).toBe('AC102-0 Berman Falk - 261102 INC');
      expect(result.data.calculated?.name).toBe('AC102-0 Berman Falk');
      expect(result.data.id).toBe('AC102-0-261102-1-INC');
    });

    it('accepts custom user input for specTag, relatedTag, vendor, and contact when allowUserInput is true', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry = createCustomRegistry([submittalFfeSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        createSubmittalFfeDynamicValidator(),
        undefined,
        undefined,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const inputDoc: Document = {
        type: 'submittal-ffe',
        data: {
          status: 'Open',
          specTag: 'CUSTOM-99',
          relatedTag: 'CUSTOM-RELATED-88',
          revision: '1',
          specTitle: 'Custom Hook Design',
          vendor: 'Custom Fabricator Inc',
          date: '261102',
          contact: 'External Consultant',
          action: 'REC',
        },
        space: {
          id: 'proj-001',
          name: '123 Main Street',
          typeId: 'projects',
          abstractStorageId: 'drive-folder-root',
        },
      };

      const result = await service.processDocument(inputDoc, 'onSubmit');
      expect(result.success).toBe(true);
      if (!result.success) return;

      // Custom fallback tuples
      expect(result.data.data.specTag).toEqual({ key: 'CUSTOM-99' });
      expect(result.data.data.relatedTag).toEqual({ key: 'CUSTOM-RELATED-88' });
      expect(result.data.data.vendor).toEqual({
        key: 'Custom Fabricator Inc',
        name: 'Custom Fabricator Inc',
      });
      expect(result.data.data.contact).toEqual({
        key: 'External Consultant',
        name: 'External Consultant',
      });
      expect(result.data.calculated?.fileName).toBe(
        'CUSTOM-99-1 Custom Fabricator Inc - 261102 External Consultant'
      );
      expect(result.data.idGroup).toBe('CUSTOM-99');
      expect(result.data.idDocument).toBe('CUSTOM-99-1');
      expect(result.data.id).toBe('CUSTOM-99-1-261102-1-External Consultant');
    });

    it('rejects missing or whitespace-only required fields', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([submittalFfeSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator,
        undefined,
        createSubmittalFfeDynamicValidator()
      );
      await service.initialize();

      // Missing specTag
      const missingSpecTagDoc: Document = {
        type: 'submittal-ffe',
        data: {
          status: 'Open',
          specTag: '   ',
          revision: '1',
          specTitle: 'HOOK',
          vendor: 'BM',
          date: '261102',
          contact: 'INC',
          action: 'REC',
        },
      };
      const specTagResult = await service.processDocument(missingSpecTagDoc, 'onSubmit');
      expect(specTagResult.success).toBe(false);
      if (!specTagResult.success) {
        expect(specTagResult.errors.some((err) => err.includes('/specTag:'))).toBe(true);
      }

      // Whitespace revision
      const whitespaceRevisionDoc: Document = {
        type: 'submittal-ffe',
        data: {
          status: 'Open',
          specTag: 'AC102',
          revision: '   ',
          specTitle: 'HOOK',
          vendor: 'BM',
          date: '261102',
          contact: 'INC',
          action: 'REC',
        },
      };
      const revisionResult = await service.processDocument(whitespaceRevisionDoc, 'onSubmit');
      expect(revisionResult.success).toBe(false);
      if (!revisionResult.success) {
        expect(revisionResult.errors.some((err) => err.includes('/revision:'))).toBe(true);
      }

      // Whitespace specTitle on custom specTag
      const whitespaceTitleDoc: Document = {
        type: 'submittal-ffe',
        data: {
          status: 'Open',
          specTag: 'CUSTOM-99',
          revision: '1',
          specTitle: '   ',
          vendor: 'BM',
          date: '261102',
          contact: 'INC',
          action: 'REC',
        },
      };
      const titleResult = await service.processDocument(whitespaceTitleDoc, 'onSubmit');
      expect(titleResult.success).toBe(false);
      if (!titleResult.success) {
        expect(titleResult.errors.some((err) => err.includes('/specTitle:'))).toBe(true);
      }
    });

    it('authoritatively re-derives non-blank LinkedField specTitle when known specTag is submitted (omitted or overridden) and requires specTitle when custom or blank-property', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const customRegistry = createCustomRegistry([submittalFfeSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        handlebarsEvaluator,
        undefined,
        createSubmittalFfeDynamicValidator(),
        undefined,
        undefined,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      // 1. Omitted specTitle (e.g. decoratedText in UI or minimal POST /documents) with known specTag
      const omittedTitleRes = await service.processDocument(
        {
          type: 'submittal-ffe',
          data: {
            status: 'Open',
            specTag: 'AC102',
            revision: '0',
            vendor: 'BM',
            date: '261102',
            contact: 'INC',
            action: 'REC',
          },
          space: {
            id: 'proj-001',
            name: '123 Main Street',
            typeId: 'projects',
            abstractStorageId: 'drive-folder-root',
          },
        },
        'onSubmit'
      );
      expect(omittedTitleRes.success).toBe(true);
      if (!omittedTitleRes.success) return;
      expect(omittedTitleRes.data.data.specTitle).toBe('HOOK');
      expect(omittedTitleRes.data.data.specTag).toEqual({ key: 'AC102', name: 'HOOK' });

      // 2. Mismatched specTitle submitted alongside lowercase known specTag -> authoritatively overwritten
      const overriddenTitleRes = await service.processDocument(
        {
          type: 'submittal-ffe',
          data: {
            status: 'Open',
            specTag: 'cg104',
            revision: '0',
            specTitle: 'Caller Supplied Override',
            vendor: 'BM',
            date: '261102',
            contact: 'INC',
            action: 'REC',
          },
          space: {
            id: 'proj-001',
            name: '123 Main Street',
            typeId: 'projects',
            abstractStorageId: 'drive-folder-root',
          },
        },
        'onSubmit'
      );
      expect(overriddenTitleRes.success).toBe(true);
      if (!overriddenTitleRes.success) return;
      expect(overriddenTitleRes.data.data.specTitle).toBe('BED - KING');
      expect(overriddenTitleRes.data.data.specTag).toEqual({ key: 'CG104', name: 'BED - KING' });

      // 3. Known specTag with blank Spec Title in table + omitted specTitle -> fails validation
      const blankPropRes = await service.processDocument(
        {
          type: 'submittal-ffe',
          data: {
            status: 'Open',
            specTag: 'BLANK-TAG',
            revision: '0',
            vendor: 'BM',
            date: '261102',
            contact: 'INC',
            action: 'REC',
          },
        },
        'onSubmit'
      );
      expect(blankPropRes.success).toBe(false);
      if (!blankPropRes.success) {
        expect(blankPropRes.errors.some((err) => err.includes('/specTitle'))).toBe(true);
      }

      // 4. Custom specTag + omitted specTitle -> fails validation
      const customOmittedRes = await service.processDocument(
        {
          type: 'submittal-ffe',
          data: {
            status: 'Open',
            specTag: 'NEW-999',
            revision: '0',
            vendor: 'BM',
            date: '261102',
            contact: 'INC',
            action: 'REC',
          },
        },
        'onSubmit'
      );
      expect(customOmittedRes.success).toBe(false);
      if (!customOmittedRes.success) {
        expect(customOmittedRes.errors.some((err) => err.includes('/specTitle'))).toBe(true);
      }
    });

    it('rejects invalid dynamic action and status choices', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const customRegistry = createCustomRegistry([submittalFfeSchema]);
      const service = createDocumentService(
        mockDispatcher,
        customRegistry,
        defaultEvaluator,
        undefined,
        createSubmittalFfeDynamicValidator()
      );
      await service.initialize();

      // Invalid action
      const invalidActionDoc: Document = {
        type: 'submittal-ffe',
        data: {
          status: 'Open',
          specTag: 'AC102',
          revision: '1',
          specTitle: 'HOOK',
          vendor: 'BM',
          date: '261102',
          contact: 'INC',
          action: 'INVALID_ACTION',
        },
      };
      const actionResult = await service.processDocument(invalidActionDoc, 'onSubmit');
      expect(actionResult.success).toBe(false);
      if (!actionResult.success) {
        expect(actionResult.errors.some((err) => err.includes('/action:'))).toBe(true);
      }

      // Invalid status
      const invalidStatusDoc: Document = {
        type: 'submittal-ffe',
        data: {
          status: 'InProgress',
          specTag: 'AC102',
          revision: '1',
          specTitle: 'HOOK',
          vendor: 'BM',
          date: '261102',
          contact: 'INC',
          action: 'REC',
        },
      };
      const statusResult = await service.processDocument(invalidStatusDoc, 'onSubmit');
      expect(statusResult.success).toBe(false);
      if (!statusResult.success) {
        expect(statusResult.errors.some((err) => err.includes('/status:'))).toBe(true);
      }
    });
  });

  describe('Declarative CalculatedField transforms and manifest validation (#374)', () => {
    const handlebarsEvaluator = new HandlebarsAdapter();

    it('evaluates prefix and uppercase transforms in template -> transforms order, preserving keys shorter than length and failing fast when required field is blank', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const ffeLikeType: DocumentType = {
        key: 'calc-transform-test',
        name: 'Calc Transform Test',
        documentSchema: {
          fields: [
            {
              key: 'specTag',
              name: 'Spec Tag',
              type: 'string',
              options: {
                source: 'specs',
                key: 'key',
                allowUserInput: true,
              },
            },
          ],
          options: {
            specs: [{ key: 'ac102', name: 'Hook' }],
          },
          calculatedFields: [
            {
              key: 'specTagGroup',
              name: 'Spec Tag Group',
              template: '{{specTag.key}}',
              transforms: [
                { type: 'prefix', length: 2 },
                { type: 'uppercase' },
              ],
              required: true,
            },
          ],
        },
        documentUiSchema: {
          events: {
            onSubmit: { catchAllWorkflow: 'Move' },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'Move',
              activitySequence: [
                {
                  type: 'MOVE_FILE',
                  payload: {
                    folderName: '05 Submittals/Closed/{{Document.calculated.specTagGroup}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const registry = createCustomRegistry([ffeLikeType]);
      const service = createDocumentService(mockDispatcher, registry, handlebarsEvaluator);
      await service.initialize();

      // Normal 2+ char lowercase key -> first 2 chars uppercased
      const normalRes = await service.processDocument(
        {
          type: 'calc-transform-test',
          data: { specTag: 'ac102' },
        },
        'onSubmit'
      );
      expect(normalRes.success).toBe(true);
      if (!normalRes.success) return;
      expect(normalRes.data.calculated?.specTagGroup).toBe('AC');
      expect(mockDispatcher.dispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          payload: { folderName: '05 Submittals/Closed/AC' },
        }),
        expect.anything()
      );

      // Shorter than 2 chars -> full uppercase key
      const shortRes = await service.processDocument(
        {
          type: 'calc-transform-test',
          data: { specTag: 'x' },
        },
        'onSubmit'
      );
      expect(shortRes.success).toBe(true);
      if (!shortRes.success) return;
      expect(shortRes.data.calculated?.specTagGroup).toBe('X');

      // Blank / whitespace value -> fail fast before dispatching
      const dispatchCountBeforeBlank = vi.mocked(mockDispatcher.dispatch).mock.calls.length;
      const blankRes = await service.processDocument(
        {
          type: 'calc-transform-test',
          data: { specTag: '   ' },
        },
        'onSubmit'
      );
      expect(blankRes.success).toBe(false);
      if (!blankRes.success) {
        expect(blankRes.errors.some((e) => e.includes('specTagGroup'))).toBe(true);
      }
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(dispatchCountBeforeBlank);
    });

    it('rejects cross-CalculatedField, Identity, invalid transform, and blank folder-routing references in validateManifestTemplates', () => {
      const manifest: DocumentType = {
        key: 'bad-calc-manifest',
        name: 'Bad Calc Manifest',
        documentSchema: {
          fields: [{ key: 'section', name: 'Section', type: 'string' }],
          calculatedFields: [
            {
              key: 'first',
              template: '{{section}}',
              transforms: [{ type: 'prefix', length: 0 }] as unknown as NonNullable<DocumentType['documentSchema']['calculatedFields']>[number]['transforms'],
            },
            {
              key: 'crossCalc',
              template: '{{Document.calculated.first}}',
            },
            {
              key: 'crossCalcBare',
              template: '{{first}}',
            },
            {
              key: 'identityRef',
              template: '{{Document.id}}-{{idDocument}}',
            },
            {
              key: 'blankRequired',
              template: '   ',
              required: true,
            },
          ],
          identity: {
            id: '{{section}}',
            idDocument: '{{section}}',
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'Archive',
              activitySequence: [
                {
                  type: 'MOVE_FILE',
                  payload: {
                    parentPath: '   ',
                    folderName: '',
                  },
                },
              ],
            },
          ],
        },
      };

      const errors = validateManifestTemplates(manifest, handlebarsEvaluator);
      expect(errors.some((e) => e.includes('calculatedFields[0].transforms'))).toBe(true);
      expect(errors.some((e) => e.includes('calculatedFields[1].template'))).toBe(true);
      expect(errors.some((e) => e.includes('calculatedFields[2].template'))).toBe(true);
      expect(errors.some((e) => e.includes('calculatedFields[3].template'))).toBe(true);
      expect(errors.some((e) => e.includes('calculatedFields[4].template'))).toBe(true);
      expect(errors.some((e) => e.includes('payload.parentPath'))).toBe(true);
      expect(errors.some((e) => e.includes('payload.folderName'))).toBe(true);
    });

    it('resolves single-hop OptionSource lookup on CalculatedField in template -> transforms -> lookup order, sanitizes paths even without document.space, and fails fast on missing/unnormalized divisions', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue(undefined),
      };
      const archLikeType: DocumentType = {
        key: 'calc-lookup-test',
        name: 'Calc Lookup Test',
        documentSchema: {
          fields: [
            { key: 'section', name: 'Section', type: 'string', required: true },
          ],
          optionSources: {
            csiDivisions: {
              provider: 'document_log',
              properties: ['key', 'folder'],
            },
          },
          calculatedFields: [
            {
              key: 'csiDivisionFolder',
              name: 'CSI Division Folder',
              template: '{{section}}',
              transforms: [{ type: 'prefix', length: 2 }],
              lookup: {
                source: 'csiDivisions',
                matchProperty: 'key',
                resultProperty: 'folder',
              },
              required: true,
            },
          ],
        },
        documentUiSchema: {
          events: {
            onSubmit: { catchAllWorkflow: 'Archive' },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'Archive',
              activitySequence: [
                {
                  type: 'MOVE_FILE',
                  payload: {
                    folderName: 'Submittals/Closed/{{Document.calculated.csiDivisionFolder}}',
                  },
                },
              ],
            },
          ],
        },
      };

      const registry = createCustomRegistry([archLikeType]);
      const optionTablePort: DocumentOptionTablePort = {
        resolveOptionTables: vi.fn().mockResolvedValue({
          csiDivisions: {
            status: 'ready',
            tuples: [
              { key: '01', folder: '01 General Requirements' },
              { key: '07', folder: '07 Thermal / Moisture: Protection.' },
            ],
          },
        }),
      };

      const service = createDocumentService(
        mockDispatcher,
        registry,
        handlebarsEvaluator,
        undefined,
        undefined,
        undefined,
        undefined,
        optionTablePort
      );
      await service.initialize();

      // 1. Valid 2-digit match WITHOUT document.space -> raw preserved on Document.calculated, path-sanitized in MOVE_FILE payload
      const validRes = await service.processDocument(
        {
          type: 'calc-lookup-test',
          data: { section: '071200' },
        },
        'onSubmit'
      );
      expect(validRes.success).toBe(true);
      if (!validRes.success) return;
      expect(validRes.data.calculated?.csiDivisionFolder).toBe('07 Thermal / Moisture: Protection.');
      expect(mockDispatcher.dispatch).toHaveBeenCalledWith(
        {
          type: 'MOVE_FILE',
          payload: {
            folderName: 'Submittals/Closed/07 Thermal - Moisture- Protection',
          },
        },
        expect.anything()
      );

      // 2. Missing CSI division (e.g. "99") -> fail fast before dispatching
      const missingRes = await service.processDocument(
        {
          type: 'calc-lookup-test',
          data: { section: '990000' },
        },
        'onSubmit'
      );
      expect(missingRes.success).toBe(false);
      if (!missingRes.success) {
        expect(missingRes.errors.some((e) => e.includes('csiDivisionFolder'))).toBe(true);
      }

      // 3. Unnormalized division ("1" vs "01") -> must NOT match "01", must fail fast
      const unnormalizedRes = await service.processDocument(
        {
          type: 'calc-lookup-test',
          data: { section: '1' },
        },
        'onSubmit'
      );
      expect(unnormalizedRes.success).toBe(false);

      // 4. Unready option table (config_error) -> fail fast
      const failingTablePort: DocumentOptionTablePort = {
        resolveOptionTables: vi.fn().mockResolvedValue({
          csiDivisions: {
            status: 'config_error',
            tuples: [],
            errorMessage: 'Named range "Options_Submittal_Arch_CSI_Divisions" not found.',
          },
        }),
      };
      const failingService = createDocumentService(
        mockDispatcher,
        registry,
        handlebarsEvaluator,
        undefined,
        undefined,
        undefined,
        undefined,
        failingTablePort
      );
      await failingService.initialize();
      const configErrRes = await failingService.processDocument(
        {
          type: 'calc-lookup-test',
          data: { section: '011000' },
        },
        'onSubmit'
      );
      expect(configErrRes.success).toBe(false);
      if (!configErrRes.success) {
        expect(configErrRes.errors[0]).toContain('Options_Submittal_Arch_CSI_Divisions');
      }
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(1);
    });

    it('rejects invalid CalculatedField lookup bindings in validateManifestTemplates', () => {
      const badLookupManifest: DocumentType = {
        key: 'bad-lookup-manifest',
        name: 'Bad Lookup Manifest',
        documentSchema: {
          fields: [{ key: 'section', name: 'Section', type: 'string' }],
          optionSources: {
            csiDivisions: {
              provider: 'document_log',
              properties: ['key', 'folder'],
            },
          },
          calculatedFields: [
            {
              key: 'unknownSource',
              template: '{{section}}',
              lookup: {
                source: 'missingSource',
                matchProperty: 'key',
                resultProperty: 'folder',
              },
            },
            {
              key: 'unknownProps',
              template: '{{section}}',
              lookup: {
                source: 'csiDivisions',
                matchProperty: 'badMatch',
                resultProperty: 'badResult',
              },
            },
          ],
        },
      };

      const errors = validateManifestTemplates(badLookupManifest, handlebarsEvaluator);
      expect(errors.some((e) => e.includes('calculatedFields[0].lookup.source'))).toBe(true);
      expect(errors.some((e) => e.includes('calculatedFields[1].lookup.matchProperty'))).toBe(true);
      expect(errors.some((e) => e.includes('calculatedFields[1].lookup.resultProperty'))).toBe(true);
    });
  });

  describe('Server-side maxSourceFiles, Drive shortcut resolution & folder rejection (#373)', () => {
    const guardedDocType: DocumentType = {
      key: 'submittal-arch',
      name: 'Submittal Arch',
      maxSourceFiles: 1,
      documentSchema: {
        fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
      },
      documentWorkflowConfig: {
        workflows: [
          {
            name: 'SubmittalWorkflow',
            activitySequence: [{ id: 'moveOriginal', type: 'MOVE_FILE', payload: { folderName: 'Submittals' } }],
          },
        ],
      },
      documentUiSchema: {
        events: {
          onSubmit: { catchAllWorkflow: 'SubmittalWorkflow' },
        },
      },
    };

    const unguardedDocType: DocumentType = {
      key: 'communication-project',
      name: 'Communication Project',
      documentSchema: {
        fields: [{ key: 'title', name: 'Title', type: 'string', required: true }],
      },
      documentWorkflowConfig: {
        workflows: [
          {
            name: 'CommWorkflow',
            activitySequence: [{ id: 'moveComm', type: 'MOVE_FILE', payload: { folderName: 'Comm' } }],
          },
        ],
      },
      documentUiSchema: {
        events: {
          onSubmit: { catchAllWorkflow: 'CommWorkflow' },
        },
      },
    };

    const createMockDriveService = (
      getFileImpl: DriveServicePort['getFile']
    ): DriveServicePort => ({
      getFile: vi.fn(getFileImpl),
      findOrCreateFolder: vi.fn(),
      resolveFolderPath: vi.fn(),
      move: vi.fn(),
      rename: vi.fn(),
      duplicate: vi.fn(),
      searchFiles: vi.fn(),
      downloadAsBuffer: vi.fn(),
      saveBuffer: vi.fn(),
      uploadStream: vi.fn(),
    });

    it('rejects > maxSourceFiles before any Drive metadata lookup or activity dispatch', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const mockDriveService = createMockDriveService(async () => ({ id: 'f', name: 'f' }));
      const registry = createCustomRegistry([guardedDocType]);
      const service = new DocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        createMockCompiledRegistry(registry),
        undefined,
        undefined,
        undefined,
        mockDriveService
      );
      await service.initialize();

      const res = await service.processDocument(
        {
          type: 'submittal-arch',
          data: { title: 'Waterproofing' },
          sourceFiles: [{ id: 'f1', origin: 'drive' }, { id: 'f2', origin: 'drive' }],
        },
        'onSubmit'
      );

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.errors[0]).toMatch(/at most 1/i);
      }
      expect(mockDriveService.getFile).not.toHaveBeenCalled();
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it('rejects Drive folders directly (both inline mimeType and Drive getFile metadata) before any activity dispatch', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn() };
      const mockDriveService = createMockDriveService(async (fileId) => ({
        id: fileId,
        name: 'Submittal Folder',
        mimeType: 'application/vnd.google-apps.folder',
      }));
      const registry = createCustomRegistry([guardedDocType]);
      const service = new DocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        createMockCompiledRegistry(registry),
        undefined,
        undefined,
        undefined,
        mockDriveService
      );
      await service.initialize();

      const inlineFolderRes = await service.processDocument(
        {
          type: 'submittal-arch',
          data: { title: 'Waterproofing' },
          sourceFiles: [{ id: 'folder-inline', origin: 'drive', mimeType: 'application/vnd.google-apps.folder' }],
        },
        'onSubmit'
      );
      expect(inlineFolderRes.success).toBe(false);
      if (!inlineFolderRes.success) {
        expect(inlineFolderRes.errors[0]).toMatch(/folder/i);
      }
      expect(mockDriveService.getFile).not.toHaveBeenCalled();
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();

      const metadataFolderRes = await service.processDocument(
        {
          type: 'submittal-arch',
          data: { title: 'Waterproofing' },
          sourceFiles: [{ id: 'folder-remote', origin: 'drive' }],
        },
        'onSubmit'
      );
      expect(metadataFolderRes.success).toBe(false);
      if (!metadataFolderRes.success) {
        expect(metadataFolderRes.errors[0]).toMatch(/folder/i);
      }
      expect(mockDriveService.getFile).toHaveBeenCalledWith('folder-remote');
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it('resolves Drive shortcuts pointing to files and updates enrichedDocument.sourceFiles, while rejecting shortcuts pointing to folders', async () => {
      const mockDispatcher: ActivityDispatcherPort = { dispatch: vi.fn().mockResolvedValue({ success: true }) };
      const mockDriveService = createMockDriveService(async (fileId) => {
        if (fileId === 'shortcut-to-pdf') {
          return {
            id: 'shortcut-to-pdf',
            name: 'Shortcut to Spec.pdf',
            mimeType: 'application/vnd.google-apps.shortcut',
            shortcutDetails: { targetId: 'target-pdf-1', targetMimeType: 'application/pdf' },
          };
        }
        if (fileId === 'target-pdf-1') {
          return {
            id: 'target-pdf-1',
            name: 'Spec.pdf',
            mimeType: 'application/pdf',
          };
        }
        if (fileId === 'shortcut-to-folder') {
          return {
            id: 'shortcut-to-folder',
            name: 'Shortcut to Folder',
            mimeType: 'application/vnd.google-apps.shortcut',
            shortcutDetails: { targetId: 'folder-target-1', targetMimeType: 'application/vnd.google-apps.folder' },
          };
        }
        return {
          id: 'folder-target-1',
          name: 'Folder Target',
          mimeType: 'application/vnd.google-apps.folder',
        };
      });

      const registry = createCustomRegistry([guardedDocType, unguardedDocType]);
      const service = new DocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        createMockCompiledRegistry(registry),
        undefined,
        undefined,
        undefined,
        mockDriveService
      );
      await service.initialize();

      const folderShortcutRes = await service.processDocument(
        {
          type: 'submittal-arch',
          data: { title: 'Waterproofing' },
          sourceFiles: [{ id: 'shortcut-to-folder', origin: 'drive' }],
        },
        'onSubmit'
      );
      expect(folderShortcutRes.success).toBe(false);
      if (!folderShortcutRes.success) {
        expect(folderShortcutRes.errors[0]).toMatch(/folder/i);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();

      const fileShortcutRes = await service.processDocument(
        {
          type: 'submittal-arch',
          data: { title: 'Waterproofing' },
          sourceFiles: [{ id: 'shortcut-to-pdf', origin: 'drive' }],
        },
        'onSubmit'
      );
      expect(fileShortcutRes.success).toBe(true);
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(1);
      const dispatchedContext = (mockDispatcher.dispatch as ReturnType<typeof vi.fn>).mock.calls[0][1] as ActivityExecutionContext & {
        document: { sourceFiles?: SourceFile[] };
      };
      expect(dispatchedContext.document.sourceFiles).toEqual([
        { id: 'target-pdf-1', name: 'Spec.pdf', mimeType: 'application/pdf', origin: 'drive' },
      ]);

      // Unguarded Communication type allows multiple files and folders
      const commRes = await service.processDocument(
        {
          type: 'communication-project',
          data: { title: 'Comm' },
          sourceFiles: [
            { id: 'f1', origin: 'drive', mimeType: 'application/pdf' },
            { id: 'folder-1', origin: 'drive', mimeType: 'application/vnd.google-apps.folder' },
          ],
        },
        'onSubmit'
      );
      expect(commRes.success).toBe(true);
    });

    it('enforces allowEmptySourceFiles before Step 1 runs (#384)', async () => {
      const mockDispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockResolvedValue({ success: true }),
      };
      const mockDriveService = createMockDriveService(async () => ({ id: 'f', name: 'f' }));
      const explicitDisallowDocType: DocumentType = {
        ...unguardedDocType,
        key: 'explicit-disallow',
        allowEmptySourceFiles: false,
      };
      const allowEmptyDocType: DocumentType = {
        ...unguardedDocType,
        key: 'allow-empty',
        allowEmptySourceFiles: true,
      };

      const registry = createCustomRegistry([
        guardedDocType,
        explicitDisallowDocType,
        allowEmptyDocType,
      ]);
      const service = new DocumentService(
        mockDispatcher,
        registry,
        defaultEvaluator,
        createMockCompiledRegistry(registry),
        undefined,
        undefined,
        undefined,
        mockDriveService
      );
      await service.initialize();

      // 1. Omitted allowEmptySourceFiles (like submittal-arch) rejects sourceFiles: [] before Step 1
      const emptyArrayRes = await service.processDocument(
        {
          type: 'submittal-arch',
          data: { title: 'Waterproofing' },
          sourceFiles: [],
        },
        'onSubmit'
      );
      expect(emptyArrayRes.success).toBe(false);
      if (!emptyArrayRes.success) {
        expect(emptyArrayRes.errors[0]).toMatch(/at least one source file|empty source files/i);
      }
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();

      // 2. Explicit allowEmptySourceFiles: false rejects both sourceFiles: [] and omitted sourceFiles before Step 1
      const explicitEmptyRes = await service.processDocument(
        {
          type: 'explicit-disallow',
          data: { title: 'No Files' },
          sourceFiles: [],
        },
        'onSubmit'
      );
      expect(explicitEmptyRes.success).toBe(false);

      const explicitUndefinedRes = await service.processDocument(
        {
          type: 'explicit-disallow',
          data: { title: 'Omitted Files' },
        },
        'onSubmit'
      );
      expect(explicitUndefinedRes.success).toBe(false);
      expect(mockDispatcher.dispatch).not.toHaveBeenCalled();

      // 3. allowEmptySourceFiles: true permits sourceFiles: []
      const allowedRes = await service.processDocument(
        {
          type: 'allow-empty',
          data: { title: 'Email Log Entry' },
          sourceFiles: [],
        },
        'onSubmit'
      );
      expect(allowedRes.success).toBe(true);
      expect(mockDispatcher.dispatch).toHaveBeenCalledTimes(1);
    });
  });

  describe('SubmittalSent end-to-end workflow at DocumentService.processDocument() seam (#375)', () => {
    const submittalArchPath = path.resolve(__dirname, '../../../assets/document-types/submittal-arch.json');
    const submittalFfePath = path.resolve(__dirname, '../../../assets/document-types/submittal-ffe.json');
    const submittalArchSchema: DocumentType = JSON.parse(fs.readFileSync(submittalArchPath, 'utf-8'));
    const submittalFfeSchema: DocumentType = JSON.parse(fs.readFileSync(submittalFfePath, 'utf-8'));
    const handlebarsEvaluator = new HandlebarsAdapter();

    it('executes SubmittalSent for submittal-arch moving and renaming atomically into Closed/<csiDivisionFolder> with FileLocator.parentId and logging URI', async () => {
      const folderMap = new Map<string, { id: string; name: string; parents: string[] }>([
        ['drive-root-1/6 Construction', { id: 'folder-6-const', name: '6 Construction', parents: ['drive-root-1'] }],
      ]);
      const createdFolders: Array<{ id: string; name: string }> = [];
      let nextFolderNum = 1;

      const driveService: DriveServicePort = {
        getFile: vi.fn().mockImplementation(async (fileId: string) => ({
          id: fileId,
          name: '08.11.00 - Doors',
          mimeType: 'application/pdf',
          parents: ['inbox-folder'],
          webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
        })),
        resolveFolderPath: vi.fn().mockImplementation(async (rootId: string, segments: string[]) => {
          const folder = folderMap.get(`${rootId}/${segments.join('/')}`);
          if (!folder) throw new FileNotFoundError(`Missing ${segments.join('/')}`);
          return folder;
        }),
        findOrCreateFolder: vi.fn().mockImplementation(async (parentId: string, name: string) => {
          const existing = createdFolders.find((f) => f.name === `${parentId}/${name}`);
          if (existing) {
            return { id: existing.id, name, parents: [parentId] };
          }
          const id = `folder-created-${nextFolderNum++}`;
          createdFolders.push({ id, name: `${parentId}/${name}` });
          return { id, name, parents: [parentId] };
        }),
        move: vi.fn().mockImplementation(async (fileId: string, targetFolderId: string, moveOpts?: { newName?: string }) => ({
          id: fileId,
          name: moveOpts?.newName ?? '08.11.00 - Doors',
          parents: [targetFolderId],
          mimeType: 'application/pdf',
          webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
        })),
        rename: vi.fn(),
        duplicate: vi.fn(),
        searchFiles: vi.fn().mockResolvedValue([]),
        downloadAsBuffer: vi.fn(),
        saveBuffer: vi.fn(),
        uploadStream: vi.fn(),
      };

      let loggedUri: string | undefined;
      const writeLogHandler = {
        canHandle: (a: Activity) => a.type === 'WRITE_LOG',
        handle: vi.fn().mockImplementation(async (_a: Activity, ctx?: ActivityExecutionContext) => {
          loggedUri = ctx?.files?.[0]?.uri;
          return { success: true };
        }),
      };

      const engine = new ActivityEngine([
        new DriveActivityHandler(driveService),
        writeLogHandler,
      ]);

      const optionTablePort: DocumentOptionTablePort = {
        resolveOptionTables: vi.fn().mockResolvedValue({
          csiDivisions: {
            status: 'ready',
            tuples: [{ key: '08', folder: '08 Openings' }],
          },
        }),
      };

      const registry = createCustomRegistry([submittalArchSchema]);
      const compiled = createMockCompiledRegistry(registry);
      await compiled.initialize();

      const service = new DocumentService(
        engine,
        registry,
        handlebarsEvaluator,
        compiled,
        {
          validateExistence: vi.fn().mockResolvedValue({
            status: { isValid: true, status: 'valid', matchedTuple: { key: 'Open' } },
            action: {
              isValid: true,
              status: 'valid',
              matchedTuple: { key: 'NOC', name: 'No Exceptions Taken', suffix: '_NOC', order: '3' },
            },
            contact: {
              isValid: true,
              status: 'valid',
              matchedTuple: { key: 'PMG', name: 'Pavarini McGovern' },
            },
          }),
        },
        undefined,
        undefined,
        driveService,
        optionTablePort
      );
      await service.initialize();

      const result = await service.processDocument(
        {
          type: 'submittal-arch',
          space: {
            id: 'proj-1',
            typeId: 'projects',
            name: '123 Main',
            abstractStorageId: 'drive-root-1',
          },
          sourceFiles: [{ id: 'arch-file-375', origin: 'drive' }],
          data: {
            status: 'Open',
            section: '081100',
            number: '001',
            revision: '0',
            title: 'Hollow Metal Doors',
            date: '261104',
            contact: 'PMG',
            action: 'NOC',
          },
        },
        'onSubmit'
      );

      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(driveService.findOrCreateFolder).toHaveBeenNthCalledWith(1, 'folder-6-const', 'Submittals');
      expect(driveService.findOrCreateFolder).toHaveBeenNthCalledWith(2, 'folder-created-1', 'Closed');
      expect(driveService.findOrCreateFolder).toHaveBeenNthCalledWith(3, 'folder-created-2', '08 Openings');
      expect(driveService.move).toHaveBeenCalledWith('arch-file-375', 'folder-created-3', {
        newName: '081100-001-0 Hollow Metal Doors - 261104 PMG_NOC.pdf',
      });
      expect(result.outputs[0]?.files).toEqual([
        {
          id: 'arch-file-375',
          name: '081100-001-0 Hollow Metal Doors - 261104 PMG_NOC.pdf',
          parentId: 'folder-created-3',
          parentName: '08 Openings',
          parentUri: 'https://drive.google.com/drive/folders/folder-created-3',
          mimeType: 'application/pdf',
          uri: 'https://drive.google.com/file/d/arch-file-375/view',
        },
      ]);
      expect(loggedUri).toBe('https://drive.google.com/file/d/arch-file-375/view');
    });

    it('executes SubmittalSent for submittal-ffe moving into Closed/<specTagGroup>/<specTag.key> without MIME suffix on Google Docs', async () => {
      const driveService: DriveServicePort = {
        getFile: vi.fn().mockImplementation(async (fileId: string) => ({
          id: fileId,
          name: 'Original FF&E Submittal',
          mimeType: 'application/vnd.google-apps.document',
          parents: ['inbox-folder'],
          webViewLink: `https://docs.google.com/document/d/${fileId}/edit`,
        })),
        resolveFolderPath: vi.fn().mockResolvedValue({
          id: 'folder-3-ffe',
          name: '3 FFE',
          parents: ['drive-root-1'],
        }),
        findOrCreateFolder: vi.fn().mockImplementation(async (parentId: string, name: string) => ({
          id: `ffe-${name}`,
          name,
          parents: [parentId],
        })),
        move: vi.fn().mockImplementation(async (fileId: string, targetFolderId: string, moveOpts?: { newName?: string }) => ({
          id: fileId,
          name: moveOpts?.newName ?? 'Original FF&E Submittal',
          parents: [targetFolderId],
          mimeType: 'application/vnd.google-apps.document',
          webViewLink: `https://docs.google.com/document/d/${fileId}/edit`,
        })),
        rename: vi.fn(),
        duplicate: vi.fn(),
        searchFiles: vi.fn().mockResolvedValue([]),
        downloadAsBuffer: vi.fn(),
        saveBuffer: vi.fn(),
        uploadStream: vi.fn(),
      };

      const writeLogHandler = {
        canHandle: (a: Activity) => a.type === 'WRITE_LOG',
        handle: vi.fn().mockResolvedValue({ success: true }),
      };

      const engine = new ActivityEngine([
        new DriveActivityHandler(driveService),
        writeLogHandler,
      ]);

      const registry = createCustomRegistry([submittalFfeSchema]);
      const compiled = createMockCompiledRegistry(registry);
      await compiled.initialize();

      const service = new DocumentService(
        engine,
        registry,
        handlebarsEvaluator,
        compiled,
        {
          validateExistence: vi.fn().mockResolvedValue({
            status: { isValid: true, status: 'valid', matchedTuple: { key: 'Open' } },
            specTag: { isValid: true, status: 'valid', matchedTuple: { key: 'ac102', name: 'HOOK' } },
            vendor: { isValid: true, status: 'valid', matchedTuple: { key: 'BM', name: 'Berman Falk' } },
            contact: { isValid: true, status: 'valid', matchedTuple: { key: 'BW', name: 'Benjamin West' } },
            action: {
              isValid: true,
              status: 'valid',
              matchedTuple: { key: 'REF', name: 'Referred', suffix: '_REF', order: '2' },
            },
          }),
        },
        undefined,
        undefined,
        driveService,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const result = await service.processDocument(
        {
          type: 'submittal-ffe',
          space: {
            id: 'proj-1',
            typeId: 'projects',
            name: '123 Main',
            abstractStorageId: 'drive-root-1',
          },
          sourceFiles: [{ id: 'ffe-doc-375', origin: 'drive' }],
          data: {
            status: 'Open',
            specTag: 'ac102',
            revision: 'A',
            specTitle: 'HOOK',
            vendor: 'BM',
            date: '261104',
            contact: 'BW',
            action: 'REF',
          },
        },
        'onSubmit'
      );

      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(driveService.findOrCreateFolder).toHaveBeenNthCalledWith(1, 'folder-3-ffe', '05 Submittals');
      expect(driveService.findOrCreateFolder).toHaveBeenNthCalledWith(2, 'ffe-05 Submittals', 'Closed');
      expect(driveService.findOrCreateFolder).toHaveBeenNthCalledWith(3, 'ffe-Closed', 'AC');
      expect(driveService.findOrCreateFolder).toHaveBeenNthCalledWith(4, 'ffe-AC', 'ac102');
      expect(driveService.move).toHaveBeenCalledWith('ffe-doc-375', 'ffe-ac102', {
        newName: 'ac102-A Berman Falk - 261104 BW_REF',
      });
      expect(result.outputs[0]?.files?.[0]).toEqual({
        id: 'ffe-doc-375',
        name: 'ac102-A Berman Falk - 261104 BW_REF',
        parentId: 'ffe-ac102',
        parentName: 'ac102',
        parentUri: 'https://drive.google.com/drive/folders/ffe-ac102',
        mimeType: 'application/vnd.google-apps.document',
        uri: 'https://docs.google.com/document/d/ffe-doc-375/edit',
      });
    });
  });

  describe('SubmittalReceived end-to-end workflow at DocumentService.processDocument() seam (#377)', () => {
    const submittalArchPath = path.resolve(__dirname, '../../../assets/document-types/submittal-arch.json');
    const submittalFfePath = path.resolve(__dirname, '../../../assets/document-types/submittal-ffe.json');
    const submittalArchSchema: DocumentType = JSON.parse(fs.readFileSync(submittalArchPath, 'utf-8'));
    const submittalFfeSchema: DocumentType = JSON.parse(fs.readFileSync(submittalFfePath, 'utf-8'));
    const handlebarsEvaluator = new HandlebarsAdapter();

    it('routes action REC on submittal-arch to SubmittalReceived: moves to Closed/, duplicates to Submittals with "_" prefix, grafts editable cover sheet, and binds WRITE_LOG to moveOriginal', async () => {
      const coverSheetBytes = await createAnonymizedSubmittalCoverSheetPdf();
      const targetDoc = await PDFDocument.create();
      targetDoc.addPage([612, 792]);
      const targetBytes = await targetDoc.save();
      const templateId = 'synthetic-arch-cover-tpl-379';
      const storedBuffers = new Map<string, Uint8Array>([
        ['arch-rec-1', targetBytes],
        [templateId, coverSheetBytes],
      ]);

      const folderMap = new Map<string, { id: string; name: string; parents: string[] }>([
        ['drive-root-1/6 Construction', { id: 'folder-6-const', name: '6 Construction', parents: ['drive-root-1'] }],
      ]);
      const createdFolders = new Map<string, { id: string; name: string; parents: string[] }>();
      let nextFolderNum = 1;

      const driveService: DriveServicePort = {
        getFile: vi.fn().mockImplementation(async (fileId: string) => ({
          id: fileId,
          name: fileId === templateId ? 'Cover Sheet.pdf' : '07.12.00 - Waterproofing',
          mimeType: 'application/pdf',
          size: storedBuffers.get(fileId)?.byteLength,
          parents: ['inbox-folder'],
          webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
        })),
        resolveFolderPath: vi.fn().mockImplementation(async (rootId: string, segments: string[]) => {
          const folder = folderMap.get(`${rootId}/${segments.join('/')}`);
          if (!folder) throw new FileNotFoundError(`Missing ${segments.join('/')}`);
          return folder;
        }),
        findOrCreateFolder: vi.fn().mockImplementation(async (parentId: string, name: string) => {
          const key = `${parentId}/${name}`;
          const existing = createdFolders.get(key);
          if (existing) {
            return existing;
          }
          const created = { id: `folder-created-${nextFolderNum++}`, name, parents: [parentId] };
          createdFolders.set(key, created);
          return created;
        }),
        move: vi.fn().mockImplementation(async (fileId: string, targetFolderId: string, moveOpts?: { newName?: string }) => ({
          id: fileId,
          name: moveOpts?.newName ?? '07.12.00 - Waterproofing',
          parents: [targetFolderId],
          mimeType: 'application/pdf',
          webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
        })),
        rename: vi.fn(),
        duplicate: vi.fn().mockImplementation(async (fileId: string, dupOpts?: { targetFolderId?: string; newName?: string }) => {
          const copyId = `${fileId}-review-copy`;
          const srcBytes = storedBuffers.get(fileId);
          if (srcBytes) {
            storedBuffers.set(copyId, srcBytes);
          }
          return {
            id: copyId,
            name: dupOpts?.newName ?? 'Copy.pdf',
            parents: dupOpts?.targetFolderId ? [dupOpts.targetFolderId] : ['folder-created-1'],
            mimeType: 'application/pdf',
            webViewLink: `https://drive.google.com/file/d/${copyId}/view`,
          };
        }),
        searchFiles: vi.fn().mockResolvedValue([]),
        downloadAsBuffer: vi.fn().mockImplementation(async (fileId: string) => {
          const buf = storedBuffers.get(fileId);
          if (!buf) throw new FileNotFoundError(`Missing buffer for ${fileId}`);
          return buf;
        }),
        saveBuffer: vi.fn().mockImplementation(async (content: Uint8Array, opts: { action: string; fileId?: string }) => {
          const id = opts.action === 'update' ? opts.fileId! : 'created-pdf';
          storedBuffers.set(id, content);
          return {
            id,
            name: '_071200-001-0 Waterproofing - 261104 PMG.pdf',
            parents: ['folder-created-1'],
            mimeType: 'application/pdf',
            webViewLink: `https://drive.google.com/file/d/${id}/view`,
          };
        }),
        uploadStream: vi.fn(),
      };

      let loggedUri: string | undefined;
      const writeLogHandler: ActivityHandler = {
        canHandle: (a: Activity) => a.type === 'WRITE_LOG',
        handle: vi.fn().mockImplementation(async (activity: Activity, ctx?: ActivityExecutionContext) => {
          const sourceStepId = activity.payload.fileSourceStepId as string | undefined;
          loggedUri = sourceStepId
            ? ctx?.stepOutputs[sourceStepId]?.files?.[0]?.uri
            : ctx?.files?.[0]?.uri;
          return {
            success: true,
            contextVariables: {
              documentLogWrite: {
                spreadsheetId: 'log-1',
                sheetName: 'Submittal Arch',
                rowNumber: 6,
                action: 'inserted',
              },
            },
          };
        }),
      };

      const registry = createCustomRegistry([submittalArchSchema]);
      const compiled = createMockCompiledRegistry(registry);
      await compiled.initialize();

      const pdfProcessor = new PdfProcessor();
      const templateRegistry = new EnvTemplateRegistryAdapter({
        getTemplatesConfig: async () => ({
          submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
        }),
        readEnvVar: (name) => (name === 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID' ? templateId : undefined),
      });
      const contentEditor = new DocumentContentEditorAdapter({ driveService, pdfProcessor });

      const engine = new ActivityEngine([
        new DriveActivityHandler(driveService),
        new DocumentContentActivityHandler({
          contentEditor,
          documentSchemaRegistry: registry,
          templateEvaluator: handlebarsEvaluator,
          templateRegistry,
        }),
        writeLogHandler,
      ]);

      const optionTablePort: DocumentOptionTablePort = {
        resolveOptionTables: vi.fn().mockResolvedValue({
          csiDivisions: {
            status: 'ready',
            tuples: [{ key: '07', folder: '07 Thermal and Moisture Protection' }],
          },
        }),
      };

      const service = new DocumentService(
        engine,
        registry,
        handlebarsEvaluator,
        compiled,
        {
          validateExistence: vi.fn().mockResolvedValue({
            status: { isValid: true, status: 'valid', matchedTuple: { key: 'Open' } },
            action: {
              isValid: true,
              status: 'valid',
              matchedTuple: { key: 'REC', name: 'Received', suffix: '', order: '1' },
            },
            contact: {
              isValid: true,
              status: 'valid',
              matchedTuple: { key: 'PMG', name: 'Pavarini McGovern' },
            },
          }),
        },
        undefined,
        undefined,
        driveService,
        optionTablePort,
        templateRegistry
      );
      await service.initialize();

      const result = await service.processDocument(
        {
          type: 'submittal-arch',
          space: {
            id: 'proj-1',
            typeId: 'projects',
            name: '123 Main',
            abstractStorageId: 'drive-root-1',
          },
          sourceFiles: [{ id: 'arch-rec-1', origin: 'drive' }],
          data: {
            status: 'Open',
            section: '071200',
            number: '001',
            revision: '0',
            title: 'Waterproofing',
            date: '261104',
            contact: 'PMG',
            action: 'REC',
          },
        },
        'onSubmit'
      );

      expect(result.success).toBe(true);
      if (!result.success) return;

      expect(result.activities.map((a) => ({ id: a.id, type: a.type }))).toEqual([
        { id: 'moveOriginal', type: 'MOVE_FILE' },
        { id: 'duplicateForReview', type: 'DUPLICATE_FILE' },
        { id: 'insertCoverSheet', type: 'INSERT_PAGES' },
        { id: 'writeLog', type: 'WRITE_LOG' },
      ]);
      expect(driveService.move).toHaveBeenCalledWith('arch-rec-1', 'folder-created-3', {
        newName: '071200-001-0 Waterproofing - 261104 PMG.pdf',
      });
      expect(driveService.duplicate).toHaveBeenCalledWith('arch-rec-1', {
        targetFolderId: 'folder-created-1',
        newName: '_071200-001-0 Waterproofing - 261104 PMG.pdf',
      });
      expect(writeLogHandler.handle).toHaveBeenCalledWith(
        {
          id: 'writeLog',
          type: 'WRITE_LOG',
          payload: { fileSourceStepId: 'moveOriginal' },
        },
        expect.anything()
      );
      expect(loggedUri).toBe('https://drive.google.com/file/d/arch-rec-1/view');
      expect(result.stepOutputs?.moveOriginal?.files?.[0]?.id).toBe('arch-rec-1');
      expect(result.stepOutputs?.duplicateForReview?.files?.[0]).toEqual({
        id: 'arch-rec-1-review-copy',
        name: '_071200-001-0 Waterproofing - 261104 PMG.pdf',
        parentId: 'folder-created-1',
        parentName: 'Submittals',
        parentUri: 'https://drive.google.com/drive/folders/folder-created-1',
        mimeType: 'application/pdf',
        uri: 'https://drive.google.com/file/d/arch-rec-1-review-copy/view',
      });

      // Verify cover sheet grafted at start, Submittal No stamped, and AcroForm remains editable
      const graftedBytes = storedBuffers.get('arch-rec-1-review-copy')!;
      const graftedDoc = await PDFDocument.load(graftedBytes);
      expect(graftedDoc.getPageCount()).toBe(2);
      const extracted = await pdfProcessor.extractFormData(graftedBytes);
      expect(extracted['Submittal No']).toBe('071200-001-0');
      expect(extracted['Submittal Response']).toBeUndefined();
      expect(extracted['Date']).toBeUndefined();
    });

    it('routes action REC on submittal-ffe to SubmittalReceived and reports partial failure when duplicateForReview fails', async () => {
      const driveService: DriveServicePort = {
        getFile: vi.fn().mockImplementation(async (fileId: string) => ({
          id: fileId,
          name: 'Original FF&E',
          mimeType: 'application/pdf',
          parents: ['inbox-folder'],
          webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
        })),
        resolveFolderPath: vi.fn().mockResolvedValue({
          id: 'folder-3-ffe',
          name: '3 FFE',
          parents: ['drive-root-1'],
        }),
        findOrCreateFolder: vi.fn().mockImplementation(async (parentId: string, name: string) => ({
          id: `ffe-${name}`,
          name,
          parents: [parentId],
        })),
        move: vi.fn().mockImplementation(async (fileId: string, targetFolderId: string, moveOpts?: { newName?: string }) => ({
          id: fileId,
          name: moveOpts?.newName ?? 'Original FF&E',
          parents: [targetFolderId],
          mimeType: 'application/pdf',
          webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
        })),
        rename: vi.fn(),
        duplicate: vi.fn().mockRejectedValue(new DriveServiceError('Drive copy error (503): Service Unavailable')),
        searchFiles: vi.fn().mockResolvedValue([]),
        downloadAsBuffer: vi.fn(),
        saveBuffer: vi.fn(),
        uploadStream: vi.fn(),
      };

      const writeLogHandler: ActivityHandler = {
        canHandle: (a: Activity) => a.type === 'WRITE_LOG',
        handle: vi.fn(),
      };

      const engine = new ActivityEngine([
        new DriveActivityHandler(driveService),
        writeLogHandler,
      ]);

      const registry = createCustomRegistry([submittalFfeSchema]);
      const compiled = createMockCompiledRegistry(registry);
      await compiled.initialize();

      const service = new DocumentService(
        engine,
        registry,
        handlebarsEvaluator,
        compiled,
        {
          validateExistence: vi.fn().mockResolvedValue({
            status: { isValid: true, status: 'valid', matchedTuple: { key: 'Open' } },
            specTag: { isValid: true, status: 'valid', matchedTuple: { key: 'CG104', name: 'BED - KING' } },
            vendor: { isValid: true, status: 'valid', matchedTuple: { key: 'BM', name: 'Berman Falk' } },
            contact: { isValid: true, status: 'valid', matchedTuple: { key: 'INC', name: 'INC Architecture' } },
            action: {
              isValid: true,
              status: 'valid',
              matchedTuple: { key: 'REC', name: 'Received', suffix: '', order: '1' },
            },
          }),
        },
        undefined,
        undefined,
        driveService,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const result = await service.processDocument(
        {
          type: 'submittal-ffe',
          space: {
            id: 'proj-1',
            typeId: 'projects',
            name: '123 Main',
            abstractStorageId: 'drive-root-1',
          },
          sourceFiles: [{ id: 'ffe-rec-1', origin: 'drive' }],
          data: {
            status: 'Open',
            specTag: 'CG104',
            revision: 'A',
            specTitle: 'BED - KING',
            vendor: 'BM',
            date: '261104',
            contact: 'INC',
            action: 'REC',
          },
        },
        'onSubmit'
      );

      expect(result.success).toBe(false);
      if (result.success) return;

      expect(result.failedStepId).toBe('duplicateForReview');
      expect(result.workflowName).toBe('SubmittalReceived');
      expect(result.errors).toEqual(['Drive copy error (503): Service Unavailable']);
      expect(result.stepOutputs?.moveOriginal?.files?.[0]).toEqual({
        id: 'ffe-rec-1',
        name: 'CG104-A Berman Falk - 261104 INC.pdf',
        parentId: 'ffe-CG104',
        parentName: 'CG104',
        parentUri: 'https://drive.google.com/drive/folders/ffe-CG104',
        mimeType: 'application/pdf',
        uri: 'https://drive.google.com/file/d/ffe-rec-1/view',
      });
      expect(result.files).toEqual(result.stepOutputs?.moveOriginal?.files);
      expect(writeLogHandler.handle).not.toHaveBeenCalled();
    });
  });

  describe('DocumentFormSchema & INSERT_DATA startup validation (#378)', () => {
    const handlebarsEvaluator = new HandlebarsAdapter();
    const baseDocumentSchema: DocumentType['documentSchema'] = {
      fields: [
        { key: 'section', name: 'Section', type: 'string', required: true },
        { key: 'number', name: 'Number', type: 'string', required: true },
        {
          key: 'action',
          name: 'Action',
          type: 'string',
          required: true,
          options: { source: 'actions', key: 'key', name: 'name' },
        },
        { key: 'date', name: 'Date', type: 'string', required: true },
      ],
      options: {
        actions: [
          { key: 'REC', name: 'Received' },
          { key: 'RR', name: 'Revise & Resubmit' },
        ],
      },
    };

    it('accepts INSERT_DATA.fields referencing writable: true DocumentFormSchema bindings and rejects missing or read-only fields', () => {
      const validManifest: DocumentType = {
        key: 'submittal-test',
        name: 'Submittal Test',
        documentSchema: baseDocumentSchema,
        documentFormSchema: {
          fields: {
            'Submittal No': { template: '{{section}}-{{number}}', writable: true },
            'Submittal Response': {
              template: '{{action.name}}',
              valueMap: { RR: 'Revise and Resubmit' },
            },
            Date: { template: '{{date}}', format: 'date', writable: false },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'StampOnly',
              activitySequence: [
                {
                  id: 'stamp',
                  type: 'INSERT_DATA',
                  payload: { fields: ['Submittal No'] },
                },
              ],
            },
          ],
        },
      };

      expect(validateManifestTemplates(validManifest, handlebarsEvaluator)).toEqual([]);

      const readOnlyManifest: DocumentType = {
        ...validManifest,
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'StampReadOnly',
              activitySequence: [
                {
                  id: 'stamp',
                  type: 'INSERT_DATA',
                  payload: { fields: ['Submittal Response', 'Date'] },
                },
              ],
            },
          ],
        },
      };
      const readOnlyErrors = validateManifestTemplates(readOnlyManifest, handlebarsEvaluator);
      expect(readOnlyErrors.length).toBe(2);
      expect(readOnlyErrors[0]).toMatch(/Submittal Response.*writable/i);
      expect(readOnlyErrors[1]).toMatch(/Date.*writable/i);

      const unknownFieldManifest: DocumentType = {
        ...validManifest,
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'StampUnknown',
              activitySequence: [
                {
                  id: 'stamp',
                  type: 'INSERT_DATA',
                  payload: { fields: ['Does Not Exist'] },
                },
              ],
            },
          ],
        },
      };
      const unknownErrors = validateManifestTemplates(unknownFieldManifest, handlebarsEvaluator);
      expect(unknownErrors.length).toBe(1);
      expect(unknownErrors[0]).toMatch(/Does Not Exist/i);

      const missingFormSchemaManifest: DocumentType = {
        key: 'submittal-no-form',
        name: 'No Form',
        documentSchema: baseDocumentSchema,
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'StampWithoutFormSchema',
              activitySequence: [
                {
                  id: 'stamp',
                  type: 'INSERT_DATA',
                  payload: { fields: ['Submittal No'] },
                },
              ],
            },
          ],
        },
      };
      const missingFormErrors = validateManifestTemplates(
        missingFormSchemaManifest,
        handlebarsEvaluator
      );
      expect(missingFormErrors.length).toBe(1);
      expect(missingFormErrors[0]).toMatch(/documentFormSchema/i);
    });
  });

  describe('INSERT_DATA end-to-end at DocumentService.processDocument() seam (#378)', () => {
    const handlebarsEvaluator = new HandlebarsAdapter();
    const pdfProcessor = new PdfProcessor();

    function createInMemoryPdfDriveService(initialFiles: Record<string, { name: string; mimeType: string; bytes?: Uint8Array; parentId?: string }>): {
      driveService: DriveServicePort;
      storedBuffers: Map<string, Uint8Array>;
    } {
      const storedBuffers = new Map<string, Uint8Array>();
      for (const [id, file] of Object.entries(initialFiles)) {
        if (file.bytes) {
          storedBuffers.set(id, file.bytes);
        }
      }

      const driveService: DriveServicePort = {
        getFile: vi.fn().mockImplementation(async (fileId: string) => {
          const entry = initialFiles[fileId];
          if (!entry) {
            throw new FileNotFoundError(`Missing ${fileId}`);
          }
          const buf = storedBuffers.get(fileId);
          return {
            id: fileId,
            name: entry.name,
            mimeType: entry.mimeType,
            ...(buf !== undefined ? { size: buf.byteLength } : {}),
            parents: [entry.parentId ?? 'folder-root'],
            webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
          };
        }),
        findOrCreateFolder: vi.fn().mockImplementation(async (parentId: string, name: string) => ({
          id: `folder-${name}`,
          name,
          parents: [parentId],
        })),
        resolveFolderPath: vi.fn().mockImplementation(async (rootId: string, segments: string[]) => ({
          id: `folder-${segments.join('-')}`,
          name: segments[segments.length - 1] ?? '',
          parents: [rootId],
        })),
        move: vi.fn().mockImplementation(async (fileId: string, targetFolderId: string, opts?: { newName?: string }) => {
          const entry = initialFiles[fileId];
          if (entry && opts?.newName) entry.name = opts.newName;
          if (entry) entry.parentId = targetFolderId;
          return {
            id: fileId,
            name: opts?.newName ?? entry?.name ?? fileId,
            mimeType: entry?.mimeType ?? 'application/pdf',
            parents: [targetFolderId],
            webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
          };
        }),
        rename: vi.fn(),
        duplicate: vi.fn().mockImplementation(async (fileId: string, opts?: { targetFolderId?: string; newName?: string }) => {
          const source = initialFiles[fileId];
          const copyId = `${fileId}-copy`;
          const copyName = opts?.newName ?? source?.name ?? `${fileId}-copy`;
          const copyParent = opts?.targetFolderId ?? source?.parentId ?? 'folder-root';
          initialFiles[copyId] = {
            name: copyName,
            mimeType: source?.mimeType ?? 'application/pdf',
            parentId: copyParent,
          };
          const sourceBytes = storedBuffers.get(fileId);
          if (sourceBytes) {
            storedBuffers.set(copyId, sourceBytes);
          }
          return {
            id: copyId,
            name: copyName,
            mimeType: source?.mimeType ?? 'application/pdf',
            parents: [copyParent],
            webViewLink: `https://drive.google.com/file/d/${copyId}/view`,
          };
        }),
        searchFiles: vi.fn().mockResolvedValue([]),
        downloadAsBuffer: vi.fn().mockImplementation(async (fileId: string) => {
          const buf = storedBuffers.get(fileId);
          if (!buf) throw new Error(`No buffer for ${fileId}`);
          return buf;
        }),
        saveBuffer: vi.fn().mockImplementation(async (content: Uint8Array, opts) => {
          if (opts.action === 'update') {
            storedBuffers.set(opts.fileId, content);
            const entry = initialFiles[opts.fileId];
            return {
              id: opts.fileId,
              name: entry?.name ?? opts.fileId,
              mimeType: opts.mimeType ?? entry?.mimeType ?? 'application/pdf',
              parents: [entry?.parentId ?? 'folder-root'],
              webViewLink: `https://drive.google.com/file/d/${opts.fileId}/view`,
            };
          }
          return {
            id: 'created-id',
            name: opts.name,
            mimeType: opts.mimeType ?? 'application/pdf',
            parents: [opts.targetFolderId],
            webViewLink: 'https://drive.google.com/file/d/created-id/view',
          };
        }),
        uploadStream: vi.fn(),
      };

      return { driveService, storedBuffers };
    }

    it('stamps only writable: true fields onto PDF without flattening, preserves read-only fields, and returns updated FileLocator[]', async () => {
      const targetPdf = await createAnonymizedSubmittalCoverSheetPdf({
        submittalResponse: 'No Exceptions Taken',
        date: '2026-10-01',
      });
      const { driveService, storedBuffers } = createInMemoryPdfDriveService({
        'pdf-1': { name: 'Submittal.pdf', mimeType: 'application/pdf', bytes: targetPdf },
      });

      const docType: DocumentType = {
        key: 'submittal-insert-data',
        name: 'Submittal Insert Data',
        documentSchema: {
          fields: [
            { key: 'section', name: 'Section', type: 'string', required: true },
            { key: 'number', name: 'Number', type: 'string', required: true },
            { key: 'revision', name: 'Revision', type: 'string', required: false },
            {
              key: 'action',
              name: 'Action',
              type: 'string',
              required: true,
              options: { source: 'actions', key: 'key', name: 'name' },
            },
            { key: 'date', name: 'Date', type: 'string', required: true },
          ],
          options: {
            actions: [
              { key: 'REC', name: 'Received' },
              { key: 'RR', name: 'Revise & Resubmit' },
            ],
          },
        },
        documentFormSchema: {
          fields: {
            'Submittal No': {
              template: '{{section}}-{{number}}-{{revision}}',
              writable: true,
            },
            'Submittal Response': {
              template: '{{action.name}}',
              valueMap: { RR: 'Revise and Resubmit' },
            },
            Date: {
              template: '{{date}}',
              format: 'date',
            },
          },
        },
        documentUiSchema: {
          events: { onSubmit: { catchAllWorkflow: 'DuplicateAndStamp' } },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'DuplicateAndStamp',
              activitySequence: [
                {
                  id: 'duplicateForReview',
                  type: 'DUPLICATE_FILE',
                  payload: { fileNamePrefix: '_' },
                },
                {
                  id: 'stampData',
                  type: 'INSERT_DATA',
                  payload: { fileSourceStepId: 'duplicateForReview' },
                },
              ],
            },
          ],
        },
      };

      const registry = createCustomRegistry([docType]);
      const contentEditor = new DocumentContentEditorAdapter({ driveService, pdfProcessor });
      const engine = new ActivityEngine([
        new DriveActivityHandler(driveService),
        new DocumentContentActivityHandler({
          contentEditor,
          documentSchemaRegistry: registry,
          templateEvaluator: handlebarsEvaluator,
        }),
      ]);

      const service = new DocumentService(
        engine,
        registry,
        handlebarsEvaluator,
        createMockCompiledRegistry(registry),
        undefined,
        undefined,
        undefined,
        driveService,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const res = await service.processDocument(
        {
          type: 'submittal-insert-data',
          sourceFiles: [{ id: 'pdf-1', origin: 'drive', name: 'Submittal.pdf', mimeType: 'application/pdf' }],
          data: {
            section: '071200',
            number: '001',
            revision: '0',
            action: 'RR',
            date: '261104',
          },
        },
        'onSubmit'
      );

      expect(res.success).toBe(true);
      if (!res.success) return;

      expect(res.stepOutputs?.stampData?.files).toEqual([
        {
          id: 'pdf-1-copy',
          name: '_Submittal.pdf',
          parentId: 'folder-root',
          parentUri: 'https://drive.google.com/drive/folders/folder-root',
          mimeType: 'application/pdf',
          uri: 'https://drive.google.com/file/d/pdf-1-copy/view',
        },
      ]);

      const stampedBuffer = storedBuffers.get('pdf-1-copy')!;
      const extracted = await pdfProcessor.extractFormData(stampedBuffer);
      expect(extracted['Submittal No']).toBe('071200-001-0');
      // Read-only fields remain untouched
      expect(extracted['Submittal Response']).toBe('No Exceptions Taken');
      expect(extracted['Date']).toBe('2026-10-01');
    });

    it('enforces valueMap canonical key precedence, emits "" for blank format: "date", and formats blank optional tokens cleanly', async () => {
      const targetPdf = await createAnonymizedSubmittalCoverSheetPdf();
      const { driveService, storedBuffers } = createInMemoryPdfDriveService({
        'pdf-2': { name: 'Target.pdf', mimeType: 'application/pdf', bytes: targetPdf },
      });

      const docType: DocumentType = {
        key: 'submittal-write-eval',
        name: 'Submittal Write Eval',
        documentSchema: {
          fields: [
            { key: 'section', name: 'Section', type: 'string', required: true },
            { key: 'number', name: 'Number', type: 'string', required: true },
            { key: 'revision', name: 'Revision', type: 'string', required: false },
            {
              key: 'action',
              name: 'Action',
              type: 'string',
              required: true,
              options: { source: 'actions', key: 'key', name: 'name' },
            },
            { key: 'date', name: 'Date', type: 'string', required: false },
          ],
          options: {
            actions: [
              { key: 'RR', name: 'Revise & Resubmit' },
              { key: 'NET', name: 'No Exceptions Taken' },
              { key: 'REJ', name: 'Rejected' },
            ],
          },
        },
        documentFormSchema: {
          fields: {
            'Submittal No': {
              template: '{{section}}-{{number}}-{{revision}}',
              writable: true,
            },
            'Submittal Response': {
              template: '{{action.name}}',
              valueMap: {
                RR: 'Revise and Resubmit',
                Rejected: 'Rejected',
              },
              writable: true,
            },
            Date: {
              template: '{{date}}',
              format: 'date',
              writable: true,
            },
          },
        },
        documentUiSchema: {
          events: { onSubmit: { catchAllWorkflow: 'StampAll' } },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'StampAll',
              activitySequence: [
                {
                  id: 'stampData',
                  type: 'INSERT_DATA',
                  payload: {},
                },
              ],
            },
          ],
        },
      };

      const registry = createCustomRegistry([docType]);
      const contentEditor = new DocumentContentEditorAdapter({ driveService, pdfProcessor });
      const engine = new ActivityEngine([
        new DocumentContentActivityHandler({
          contentEditor,
          documentSchemaRegistry: registry,
          templateEvaluator: handlebarsEvaluator,
        }),
      ]);

      const service = new DocumentService(
        engine,
        registry,
        handlebarsEvaluator,
        createMockCompiledRegistry(registry),
        undefined,
        undefined,
        undefined,
        driveService,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      // Case 1: canonical key match in valueMap (RR -> Revise and Resubmit even though template is {{action.name}} = "Revise & Resubmit"),
      // blank optional revision -> "071200-001" without trailing hyphen,
      // blank date -> "" (does not fail or emit placeholder)
      const res1 = await service.processDocument(
        {
          type: 'submittal-write-eval',
          sourceFiles: [{ id: 'pdf-2', origin: 'drive', name: 'Target.pdf', mimeType: 'application/pdf' }],
          data: {
            section: '071200',
            number: '001',
            action: 'RR',
            date: '',
          },
        },
        'onSubmit'
      );
      expect(res1.success).toBe(true);
      const extracted1 = await pdfProcessor.extractFormData(storedBuffers.get('pdf-2')!);
      expect(extracted1['Submittal No']).toBe('071200-001');
      expect(extracted1['Submittal Response']).toBe('Revise and Resubmit');
      expect(extracted1['Date']).toBeUndefined();

      // Case 2: formatted date (yyMMdd -> yyyy-MM-dd) & rendered fallback / unmapped action
      const res2 = await service.processDocument(
        {
          type: 'submittal-write-eval',
          sourceFiles: [{ id: 'pdf-2', origin: 'drive', name: 'Target.pdf', mimeType: 'application/pdf' }],
          data: {
            section: '071200',
            number: '002',
            revision: 'B',
            action: 'NET',
            date: '261104',
          },
        },
        'onSubmit'
      );
      expect(res2.success).toBe(true);
      const extracted2 = await pdfProcessor.extractFormData(storedBuffers.get('pdf-2')!);
      expect(extracted2['Submittal No']).toBe('071200-002-B');
      expect(extracted2['Submittal Response']).toBe('No Exceptions Taken');
      expect(extracted2['Date']).toBe('2026-11-04');
    });

    it('skips Drive download and upload when evaluated writable data is empty, and respects fields allowlist', async () => {
      const targetPdf = await createAnonymizedSubmittalCoverSheetPdf({
        date: '2026-01-15',
      });
      const { driveService, storedBuffers } = createInMemoryPdfDriveService({
        'pdf-3': { name: 'Target3.pdf', mimeType: 'application/pdf', bytes: targetPdf },
      });

      const docType: DocumentType = {
        key: 'submittal-skip-empty',
        name: 'Submittal Skip Empty',
        documentSchema: {
          fields: [
            { key: 'section', name: 'Section', type: 'string', required: false },
            { key: 'number', name: 'Number', type: 'string', required: false },
            { key: 'date', name: 'Date', type: 'string', required: false },
          ],
        },
        documentFormSchema: {
          fields: {
            'Submittal No': {
              template: '{{section}}-{{number}}',
              writable: true,
            },
            Date: {
              template: '{{date}}',
              format: 'date',
              writable: true,
            },
          },
        },
        documentUiSchema: {
          events: {
            onSubmit: { catchAllWorkflow: 'StampOnlySubmittalNo' },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'StampOnlySubmittalNo',
              activitySequence: [
                {
                  id: 'stampData',
                  type: 'INSERT_DATA',
                  payload: { fields: ['Submittal No'] },
                },
              ],
            },
          ],
        },
      };

      const registry = createCustomRegistry([docType]);
      const contentEditor = new DocumentContentEditorAdapter({ driveService, pdfProcessor });
      const engine = new ActivityEngine([
        new DocumentContentActivityHandler({
          contentEditor,
          documentSchemaRegistry: registry,
          templateEvaluator: handlebarsEvaluator,
        }),
      ]);

      const service = new DocumentService(
        engine,
        registry,
        handlebarsEvaluator,
        createMockCompiledRegistry(registry),
        undefined,
        undefined,
        undefined,
        driveService,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      // Empty tokens -> "--" collapses to "" -> skip Drive download/upload
      const emptyRes = await service.processDocument(
        {
          type: 'submittal-skip-empty',
          sourceFiles: [{ id: 'pdf-3', origin: 'drive', name: 'Target3.pdf', mimeType: 'application/pdf' }],
          data: {},
        },
        'onSubmit'
      );
      expect(emptyRes.success).toBe(true);
      expect(driveService.downloadAsBuffer).not.toHaveBeenCalled();
      expect(driveService.saveBuffer).not.toHaveBeenCalled();

      // Non-empty Submittal No with fields: ['Submittal No'] -> stamps Submittal No only, keeps Date untouched
      const populatedRes = await service.processDocument(
        {
          type: 'submittal-skip-empty',
          sourceFiles: [{ id: 'pdf-3', origin: 'drive', name: 'Target3.pdf', mimeType: 'application/pdf' }],
          data: { section: '071200', number: '005', date: '261104' },
        },
        'onSubmit'
      );
      expect(populatedRes.success).toBe(true);
      expect(driveService.saveBuffer).toHaveBeenCalledTimes(1);
      const extracted = await pdfProcessor.extractFormData(storedBuffers.get('pdf-3')!);
      expect(extracted['Submittal No']).toBe('071200-005');
      expect(extracted['Date']).toBe('2026-01-15');
    });

    it('fails explicitly on unsupported target MIME types during INSERT_DATA', async () => {
      const { driveService } = createInMemoryPdfDriveService({
        'gdoc-target': {
          name: 'Submittal Doc',
          mimeType: 'application/vnd.google-apps.document',
        },
      });

      const docType: DocumentType = {
        key: 'submittal-unsupported-mime',
        name: 'Submittal Unsupported MIME',
        documentSchema: {
          fields: [{ key: 'section', name: 'Section', type: 'string', required: true }],
        },
        documentFormSchema: {
          fields: {
            'Submittal No': { template: '{{section}}', writable: true },
          },
        },
        documentUiSchema: {
          events: { onSubmit: { catchAllWorkflow: 'StampDoc' } },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'StampDoc',
              activitySequence: [
                { id: 'stampData', type: 'INSERT_DATA', payload: {} },
              ],
            },
          ],
        },
      };

      const registry = createCustomRegistry([docType]);
      const contentEditor = new DocumentContentEditorAdapter({ driveService, pdfProcessor });
      const engine = new ActivityEngine([
        new DocumentContentActivityHandler({
          contentEditor,
          documentSchemaRegistry: registry,
          templateEvaluator: handlebarsEvaluator,
        }),
      ]);

      const service = new DocumentService(
        engine,
        registry,
        handlebarsEvaluator,
        createMockCompiledRegistry(registry),
        undefined,
        undefined,
        undefined,
        driveService,
        undefined,
        mockSubmittalTemplateRegistry
      );
      await service.initialize();

      const res = await service.processDocument(
        {
          type: 'submittal-unsupported-mime',
          sourceFiles: [
            {
              id: 'gdoc-target', origin: 'drive',
              name: 'Submittal Doc',
              mimeType: 'application/vnd.google-apps.document',
            },
          ],
          data: { section: '071200' },
        },
        'onSubmit'
      );

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.failedStepId).toBe('stampData');
        expect(res.workflowName).toBe('StampDoc');
        expect(res.errors[0]).toMatch(/application\/vnd\.google-apps\.document/i);
      }
      expect(driveService.saveBuffer).not.toHaveBeenCalled();
    });
  });

  describe('INSERT_PAGES startup validation and pre-flight TemplateRegistryPort (#379)', () => {
    const handlebarsEvaluator = new HandlebarsAdapter();

    it('rejects invalid INSERT_PAGES payloads (mutually exclusive templateKey/sourceStepId, unknown sourceStepId, invalid position/sourcePages, undeclared templateKey)', () => {
      const makeDocType = (activitySequence: Activity[]): DocumentType => ({
        key: 'insert-pages-validation',
        name: 'Insert Pages Validation',
        documentSchema: {
          fields: [{ key: 'section', name: 'Section', type: 'string', required: true }],
        },
        documentWorkflowConfig: {
          workflows: [{ name: 'W1', activitySequence }],
        },
      });

      const bothErrors = validateManifestTemplates(
        makeDocType([
          { id: 'step1', type: 'MOVE_FILE', payload: {} },
          {
            id: 'step2',
            type: 'INSERT_PAGES',
            payload: { templateKey: 'submittalCoverSheet', sourceStepId: 'step1' },
          },
        ]),
        handlebarsEvaluator
      );
      expect(bothErrors.some((e) => /templateKey.*sourceStepId|mutually exclusive|cannot specify both/i.test(e))).toBe(true);

      const neitherErrors = validateManifestTemplates(
        makeDocType([{ id: 'step1', type: 'INSERT_PAGES', payload: {} }]),
        handlebarsEvaluator
      );
      expect(neitherErrors.some((e) => /templateKey.*sourceStepId|must specify/i.test(e))).toBe(true);

      const badSourceStepErrors = validateManifestTemplates(
        makeDocType([
          { id: 'step1', type: 'INSERT_PAGES', payload: { sourceStepId: 'step2' } },
          { id: 'step2', type: 'MOVE_FILE', payload: {} },
        ]),
        handlebarsEvaluator
      );
      expect(badSourceStepErrors.some((e) => /sourceStepId/i.test(e))).toBe(true);

      const badOptionsErrors = validateManifestTemplates(
        makeDocType([
          {
            id: 'step1',
            type: 'INSERT_PAGES',
            payload: {
              templateKey: 'submittalCoverSheet',
              position: -1,
              sourcePages: [1, 1],
              fillForm: 'yes',
              onUnmodifiableTarget: { strategy: 'invalidStrategy' },
            },
          },
          {
            id: 'stepBadSibling',
            type: 'INSERT_PAGES',
            payload: {
              templateKey: 'submittalCoverSheet',
              onUnmodifiableTarget: { strategy: 'createSiblingPdf', fileName: '   ' },
            },
          },
        ]),
        handlebarsEvaluator,
        { configuredTemplateKeys: ['submittalCoverSheet'] }
      );
      expect(badOptionsErrors.some((e) => /position/i.test(e))).toBe(true);
      expect(badOptionsErrors.some((e) => /sourcePages/i.test(e))).toBe(true);
      expect(badOptionsErrors.some((e) => /fillForm/i.test(e))).toBe(true);
      expect(badOptionsErrors.some((e) => /onUnmodifiableTarget/i.test(e) && /strategy/i.test(e))).toBe(true);
      expect(badOptionsErrors.some((e) => /onUnmodifiableTarget/i.test(e) && /fileName/i.test(e))).toBe(true);

      const undeclaredTemplateErrors = validateManifestTemplates(
        makeDocType([
          {
            id: 'step1',
            type: 'INSERT_PAGES',
            payload: { templateKey: 'missingTemplate' },
          },
        ]),
        handlebarsEvaluator,
        { configuredTemplateKeys: ['submittalCoverSheet'] }
      );
      expect(undeclaredTemplateErrors.some((e) => /missingTemplate/i.test(e))).toBe(true);

      const validErrors = validateManifestTemplates(
        makeDocType([
          { id: 'step1', type: 'MOVE_FILE', payload: {} },
          {
            id: 'step2',
            type: 'INSERT_PAGES',
            payload: {
              fileSourceStepId: 'step1',
              templateKey: 'submittalCoverSheet',
              position: 'start',
              sourcePages: [1],
              fillForm: true,
            },
          },
          {
            id: 'step3',
            type: 'INSERT_PAGES',
            payload: {
              fileSourceStepId: 'step2',
              sourceStepId: 'step1',
              position: 1,
            },
          },
        ]),
        handlebarsEvaluator,
        { configuredTemplateKeys: ['submittalCoverSheet'] }
      );
      expect(validErrors).toEqual([]);
    });

    it('validates active workflow templateKey pre-flight before step 1 mutates Drive and redacts secrets on step errors', async () => {
      const confidentialId = 'confidential-template-id-abc999';
      const docType: DocumentType = {
        key: 'preflight-doc',
        name: 'Preflight Doc',
        documentSchema: {
          fields: [{ key: 'mode', name: 'Mode', type: 'string', required: true }],
        },
        documentUiSchema: {
          events: {
            onSubmit: {
              rules: [{ matchFields: { mode: 'cover' }, workflow: 'WithCover' }],
              catchAllWorkflow: 'NoCover',
            },
          },
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'WithCover',
              activitySequence: [
                { id: 'moveOriginal', type: 'MOVE_FILE', payload: {} },
                {
                  id: 'insertCoverSheet',
                  type: 'INSERT_PAGES',
                  payload: {
                    fileSourceStepId: 'moveOriginal',
                    templateKey: 'submittalCoverSheet',
                    position: 'start',
                    sourcePages: [1],
                  },
                },
              ],
            },
            {
              name: 'NoCover',
              activitySequence: [{ id: 'moveOriginal', type: 'MOVE_FILE', payload: {} }],
            },
          ],
        },
      };

      const registry = createCustomRegistry([docType]);
      const compiled = createMockCompiledRegistry(registry);
      await compiled.initialize();

      let failPreflight = true;
      const moveSpy = vi.fn().mockResolvedValue({
        success: true,
        files: [{ id: 'moved-1', name: 'Moved.pdf', mimeType: 'application/pdf' }],
      });
      const dispatcher: ActivityDispatcherPort = {
        dispatch: vi.fn().mockImplementation(async (activity: Activity) => {
          if (activity.type === 'MOVE_FILE') {
            return moveSpy(activity);
          }
          return {
            success: false,
            error: `Drive failed reading ${confidentialId}`,
          };
        }),
      };

      const templateRegistry: TemplateRegistryPort = {
        resolveTemplate: vi.fn().mockImplementation(async (key: string) => {
          if (failPreflight) {
            throw new Error(`Missing env var for ${key}`);
          }
          return { templateKey: key, fileId: confidentialId };
        }),
        redactSecrets: (msg: string) => msg.split(confidentialId).join('[REDACTED_TEMPLATE_ID]'),
      };

      const service = new DocumentService(
        dispatcher,
        registry,
        handlebarsEvaluator,
        compiled,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        templateRegistry
      );
      await service.initialize();

      // 1. Active workflow WithCover fails pre-flight BEFORE step 1 (MOVE_FILE) runs
      const preflightFail = await service.processDocument(
        { type: 'preflight-doc', data: { mode: 'cover' } },
        'onSubmit'
      );
      expect(preflightFail.success).toBe(false);
      if (!preflightFail.success) {
        expect(preflightFail.errors[0]).toMatch(/Missing env var for submittalCoverSheet/);
      }
      expect(moveSpy).not.toHaveBeenCalled();

      // 2. Workflow NoCover does NOT reference templateKey, so it succeeds even when env var is missing
      const noCoverOk = await service.processDocument(
        { type: 'preflight-doc', data: { mode: 'plain' } },
        'onSubmit'
      );
      expect(noCoverOk.success).toBe(true);
      expect(moveSpy).toHaveBeenCalledTimes(1);

      // 3. When pre-flight passes and step 2 leaks confidentialId in an error, DocumentService redacts it
      failPreflight = false;
      const stepFail = await service.processDocument(
        { type: 'preflight-doc', data: { mode: 'cover' } },
        'onSubmit'
      );
      expect(stepFail.success).toBe(false);
      if (!stepFail.success) {
        expect(stepFail.failedStepId).toBe('insertCoverSheet');
        expect(stepFail.errors[0]).not.toContain(confidentialId);
        expect(stepFail.errors[0]).toContain('[REDACTED_TEMPLATE_ID]');
      }
    });

    it('executes SubmittalReceived on submittal-ffe end-to-end with editable cover-sheet grafting, namespace collision isolation, and fail-fast secret redaction', async () => {
      const submittalFfePath = path.resolve(__dirname, '../../../assets/document-types/submittal-ffe.json');
      const submittalFfeSchema: DocumentType = JSON.parse(fs.readFileSync(submittalFfePath, 'utf-8'));

      const coverSheetBytes = await createAnonymizedSubmittalCoverSheetPdf();
      // Target PDF with colliding "Submittal No" + own "Vendor Note" AcroForm fields
      const targetDoc = await PDFDocument.create();
      const targetPage = targetDoc.addPage([612, 792]);
      const targetForm = targetDoc.getForm();
      const collidingField = targetForm.createTextField('Submittal No');
      collidingField.setText('VENDOR-OLD-NO');
      collidingField.addToPage(targetPage, { x: 50, y: 700, width: 140, height: 20 });
      const vendorNote = targetForm.createTextField('Vendor Note');
      vendorNote.setText('Editable Target Field');
      vendorNote.addToPage(targetPage, { x: 50, y: 660, width: 180, height: 20 });
      const validTargetBytes = await targetDoc.save();

      const confidentialTemplateId = 'secret-ffe-cover-sheet-drive-id-777';
      let currentTemplateEnv: string | undefined = undefined;

      const buildScenario = (opts?: { failTemplateDownload?: boolean; corruptTarget?: boolean; failSave?: boolean }) => {
        const storedBuffers = new Map<string, Uint8Array>([
          ['ffe-orig-1', opts?.corruptTarget ? new Uint8Array([9, 8, 7, 6]) : validTargetBytes],
          [confidentialTemplateId, coverSheetBytes],
        ]);
        const driveService: DriveServicePort = {
          getFile: vi.fn().mockImplementation(async (fileId: string) => ({
            id: fileId,
            name: fileId === confidentialTemplateId ? 'Template.pdf' : 'FFE Upload.pdf',
            mimeType: 'application/pdf',
            size: storedBuffers.get(fileId)?.byteLength,
            parents: ['inbox-folder'],
            webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
          })),
          resolveFolderPath: vi.fn().mockResolvedValue({
            id: 'folder-3-ffe',
            name: '3 FFE',
            parents: ['drive-root-1'],
          }),
          findOrCreateFolder: vi.fn().mockImplementation(async (parentId: string, name: string) => ({
            id: `ffe-${name}`,
            name,
            parents: [parentId],
          })),
          move: vi.fn().mockImplementation(async (fileId: string, targetFolderId: string, moveOpts?: { newName?: string }) => ({
            id: fileId,
            name: moveOpts?.newName ?? 'FFE Upload.pdf',
            parents: [targetFolderId],
            mimeType: 'application/pdf',
            webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
          })),
          rename: vi.fn(),
          duplicate: vi.fn().mockImplementation(async (fileId: string, dupOpts?: { targetFolderId?: string; newName?: string }) => {
            const copyId = `${fileId}-review-copy`;
            const bytes = storedBuffers.get(fileId);
            if (bytes) {
              storedBuffers.set(copyId, bytes);
            }
            return {
              id: copyId,
              name: dupOpts?.newName ?? 'Copy.pdf',
              parents: dupOpts?.targetFolderId ? [dupOpts.targetFolderId] : ['ffe-05 Submittals'],
              mimeType: 'application/pdf',
              webViewLink: `https://drive.google.com/file/d/${copyId}/view`,
            };
          }),
          searchFiles: vi.fn().mockResolvedValue([]),
          downloadAsBuffer: vi.fn().mockImplementation(async (fileId: string) => {
            if (fileId === confidentialTemplateId && opts?.failTemplateDownload) {
              throw new DriveServiceError(`Drive error downloading ${confidentialTemplateId}`);
            }
            const buf = storedBuffers.get(fileId);
            if (!buf) throw new FileNotFoundError(`Missing ${fileId}`);
            return buf;
          }),
          saveBuffer: vi.fn().mockImplementation(async (content: Uint8Array, saveOpts: { action: string; fileId?: string }) => {
            if (opts?.failSave) {
              throw new DriveServiceError('Drive upload error (503): Service Unavailable');
            }
            const id = saveOpts.action === 'update' ? saveOpts.fileId! : 'created-id';
            storedBuffers.set(id, content);
            return {
              id,
              name: '_CG104-A Berman Falk - 261104 INC.pdf',
              parents: ['ffe-05 Submittals'],
              mimeType: 'application/pdf',
              webViewLink: `https://drive.google.com/file/d/${id}/view`,
            };
          }),
          uploadStream: vi.fn(),
        };

        let loggedFileId: string | undefined;
        const writeLogHandler: ActivityHandler = {
          canHandle: (a: Activity) => a.type === 'WRITE_LOG',
          handle: vi.fn().mockImplementation(async (activity: Activity, ctx?: ActivityExecutionContext) => {
            const sourceStepId = activity.payload.fileSourceStepId as string | undefined;
            loggedFileId = sourceStepId
              ? ctx?.stepOutputs[sourceStepId]?.files?.[0]?.id
              : ctx?.files?.[0]?.id;
            return { success: true };
          }),
        };

        const registry = createCustomRegistry([submittalFfeSchema]);
        const compiled = createMockCompiledRegistry(registry);
        const pdfProcessor = new PdfProcessor();
        const templateRegistry = new EnvTemplateRegistryAdapter({
          getTemplatesConfig: async () => ({
            submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
          }),
          readEnvVar: (name) =>
            name === 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID' ? currentTemplateEnv : undefined,
        });
        const contentEditor = new DocumentContentEditorAdapter({ driveService, pdfProcessor });
        const engine = new ActivityEngine([
          new DriveActivityHandler(driveService),
          new DocumentContentActivityHandler({
            contentEditor,
            documentSchemaRegistry: registry,
            templateEvaluator: handlebarsEvaluator,
            templateRegistry,
          }),
          writeLogHandler,
        ]);

        const service = new DocumentService(
          engine,
          registry,
          handlebarsEvaluator,
          compiled,
          {
            validateExistence: vi.fn().mockResolvedValue({
              status: { isValid: true, status: 'valid', matchedTuple: { key: 'Open' } },
              specTag: { isValid: true, status: 'valid', matchedTuple: { key: 'CG104', name: 'BED - KING' } },
              vendor: { isValid: true, status: 'valid', matchedTuple: { key: 'BM', name: 'Berman Falk' } },
              contact: { isValid: true, status: 'valid', matchedTuple: { key: 'INC', name: 'INC Architecture' } },
              action: {
                isValid: true,
                status: 'valid',
                matchedTuple: { key: 'REC', name: 'Received', suffix: '', order: '1' },
              },
            }),
          },
          undefined,
        undefined,
          driveService,
          undefined,
          templateRegistry
        );

        return {
          service,
          compiled,
          driveService,
          storedBuffers,
          writeLogHandler,
          pdfProcessor,
          getLoggedFileId: () => loggedFileId,
        };
      };

      const inputPayload = {
        type: 'submittal-ffe',
        space: {
          id: 'proj-1',
          typeId: 'projects',
          name: '123 Main',
          abstractStorageId: 'drive-root-1',
        },
        sourceFiles: [{ id: 'ffe-orig-1', origin: 'drive' }],
        data: {
          status: 'Open',
          specTag: 'CG104',
          revision: 'A',
          specTitle: 'BED - KING',
          vendor: 'BM',
          date: '261104',
          contact: 'INC',
          action: 'REC',
        },
      };

      // 1. Pre-flight rejects unset env var BEFORE moveOriginal mutates Drive
      const preflight = buildScenario();
      await preflight.compiled.initialize();
      await preflight.service.initialize();
      const preflightRes = await preflight.service.processDocument(inputPayload, 'onSubmit');
      expect(preflightRes.success).toBe(false);
      expect(preflight.driveService.move).not.toHaveBeenCalled();

      // 2. Happy path: single-pass grafting, namespace collision isolation, editable round-trip, WRITE_LOG bound to moveOriginal
      currentTemplateEnv = confidentialTemplateId;
      const happy = buildScenario();
      await happy.compiled.initialize();
      await happy.service.initialize();
      const happyRes = await happy.service.processDocument(inputPayload, 'onSubmit');
      expect(happyRes.success).toBe(true);
      if (happyRes.success) {
        expect(happyRes.activities.map((a) => a.id)).toEqual([
          'moveOriginal',
          'duplicateForReview',
          'insertCoverSheet',
          'writeLog',
        ]);
        expect(happy.getLoggedFileId()).toBe('ffe-orig-1');
        expect(happy.driveService.saveBuffer).toHaveBeenCalledTimes(1);

        const graftedBytes = happy.storedBuffers.get('ffe-orig-1-review-copy')!;
        const extracted = await happy.pdfProcessor.extractFormData(graftedBytes);
        expect(extracted['Submittal No']).toBe('CG104-A');
        expect(extracted['Submittal Response']).toBeUndefined();
        expect(extracted['Date']).toBeUndefined();
        expect(extracted['Vendor Note']).toBe('Editable Target Field');
        expect(extracted['__target.Submittal No']).toBe('VENDOR-OLD-NO');

        // Confirm zero flattening: fields remain editable in a subsequent fill
        const editedBytes = await happy.pdfProcessor.processFormSubmission(graftedBytes, {
          'Submittal Response': 'No Exceptions Taken',
          Date: '2026-11-10',
        });
        const reExtracted = await happy.pdfProcessor.extractFormData(editedBytes);
        expect(reExtracted['Submittal Response']).toBe('No Exceptions Taken');
        expect(reExtracted['Date']).toBe('2026-11-10');
        expect(reExtracted['Submittal No']).toBe('CG104-A');
      }

      // 3. DocumentTemplate download error fails fast with secret ID redacted and partial state preserved
      const tplFail = buildScenario({ failTemplateDownload: true });
      await tplFail.compiled.initialize();
      await tplFail.service.initialize();
      const tplFailRes = await tplFail.service.processDocument(inputPayload, 'onSubmit');
      expect(tplFailRes.success).toBe(false);
      if (!tplFailRes.success) {
        expect(tplFailRes.failedStepId).toBe('insertCoverSheet');
        expect(tplFailRes.workflowName).toBe('SubmittalReceived');
        expect(tplFailRes.errors[0]).not.toContain(confidentialTemplateId);
        expect(tplFailRes.errors[0]).toContain('[REDACTED_TEMPLATE_ID]');
        expect(tplFailRes.stepOutputs?.moveOriginal).toBeDefined();
        expect(tplFailRes.stepOutputs?.duplicateForReview).toBeDefined();
      }
      expect(tplFail.writeLogHandler.handle).not.toHaveBeenCalled();

      // 4. Corrupted target PDF fails fast without saving or writing log
      const corruptFail = buildScenario({ corruptTarget: true });
      await corruptFail.compiled.initialize();
      await corruptFail.service.initialize();
      const corruptRes = await corruptFail.service.processDocument(inputPayload, 'onSubmit');
      expect(corruptRes.success).toBe(false);
      if (!corruptRes.success) {
        expect(corruptRes.failedStepId).toBe('insertCoverSheet');
        expect(corruptRes.errors[0]).not.toContain(confidentialTemplateId);
      }
      expect(corruptFail.driveService.saveBuffer).not.toHaveBeenCalled();
      expect(corruptFail.writeLogHandler.handle).not.toHaveBeenCalled();

      // 5. Drive saveBuffer error fails fast without writing log
      const saveFail = buildScenario({ failSave: true });
      await saveFail.compiled.initialize();
      await saveFail.service.initialize();
      const saveFailRes = await saveFail.service.processDocument(inputPayload, 'onSubmit');
      expect(saveFailRes.success).toBe(false);
      if (!saveFailRes.success) {
        expect(saveFailRes.failedStepId).toBe('insertCoverSheet');
        expect(saveFailRes.errors[0]).toMatch(/503/);
      }
      expect(saveFail.writeLogHandler.handle).not.toHaveBeenCalled();
    });
  });

  describe('INSERT_PAGES onUnmodifiableTarget (createSiblingPdf) at DocumentService.processDocument() seam (#380)', () => {
    const handlebarsEvaluator = new HandlebarsAdapter();

    it('handles all five unmodifiable target triggers on submittal-arch SubmittalReceived, preserves prior notices, keeps duplicate untouched, binds WRITE_LOG to moveOriginal, and fails fast on corrupted PDFs', async () => {
      const submittalArchPath = path.resolve(
        __dirname,
        '../../../assets/document-types/submittal-arch.json'
      );
      const submittalArchSchema: DocumentType = JSON.parse(
        fs.readFileSync(submittalArchPath, 'utf-8')
      );

      const coverSheetBytes = await createAnonymizedSubmittalCoverSheetPdf();

      const pureXfaDoc = await PDFDocument.create();
      pureXfaDoc.addPage([400, 400]);
      pureXfaDoc.catalog
        .getOrCreateAcroForm()
        .dict.set(
          PDFName.of('XFA'),
          pureXfaDoc.context.register(pureXfaDoc.context.flateStream('<xdp/>'))
        );
      const pureXfaBytes = await pureXfaDoc.save({ updateFieldAppearances: false });

      const signedDoc = await PDFDocument.create();
      const sPage = signedDoc.addPage([400, 400]);
      const sForm = signedDoc.getForm();
      const sigValRef = signedDoc.context.register(
        signedDoc.context.obj({
          Type: 'Sig',
          Filter: 'Adobe.PPKLite',
          ByteRange: [0, 100, 200, 300],
          Contents: PDFString.of('0000'),
        })
      );
      const sigRef = signedDoc.context.register(
        signedDoc.context.obj({
          FT: 'Sig',
          T: PDFString.of('DigitalSig'),
          V: sigValRef,
          Type: 'Annot',
          Subtype: 'Widget',
          Rect: [20, 300, 180, 340],
          P: sPage.ref,
        })
      );
      sForm.acroForm.addField(sigRef);
      sForm.acroForm.dict.set(PDFName.of('SigFlags'), signedDoc.context.obj(3));
      sPage.node.addAnnot(sigRef);
      const signedBytes = await signedDoc.save({ updateFieldAppearances: false });

      const normalDoc = await PDFDocument.create();
      normalDoc.addPage([400, 400]);
      const normalBytes = await normalDoc.save();

      const confidentialTemplateId = 'secret-arch-cover-sheet-id-380';

      const runTrigger = async (cfg: {
        mode: 'non_pdf' | 'encrypted' | 'pure_xfa' | 'signed' | 'oversized' | 'corrupted';
      }) => {
        const targetMime =
          cfg.mode === 'non_pdf'
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : 'application/pdf';
        const targetName = cfg.mode === 'non_pdf' ? 'Door Hardware.docx' : 'Door Hardware.pdf';
        const targetBuf =
          cfg.mode === 'pure_xfa'
            ? pureXfaBytes
            : cfg.mode === 'signed'
              ? signedBytes
              : cfg.mode === 'corrupted'
                ? new Uint8Array([1, 2, 3, 4])
                : cfg.mode === 'non_pdf'
                  ? new Uint8Array([80, 75, 3, 4])
                  : normalBytes;

        const maxBytes = cfg.mode === 'oversized' ? coverSheetBytes.byteLength + 100 : 10_000_000;
        const storedBuffers = new Map<string, Uint8Array>([
          ['arch-orig-1', targetBuf],
          [confidentialTemplateId, coverSheetBytes],
        ]);
        const targetSize = cfg.mode === 'oversized' ? maxBytes + 500 : targetBuf.byteLength;

        const driveService: DriveServicePort = {
          getFile: vi.fn().mockImplementation(async (fileId: string) => ({
            id: fileId,
            name: fileId === confidentialTemplateId ? 'Template.pdf' : targetName,
            mimeType: fileId === confidentialTemplateId ? 'application/pdf' : targetMime,
            size: fileId === confidentialTemplateId ? coverSheetBytes.byteLength : targetSize,
            parents: fileId.endsWith('-review') ? ['arch-Submittals'] : ['inbox-folder'],
            webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
          })),
          resolveFolderPath: vi.fn().mockResolvedValue({
            id: 'folder-6-construction',
            name: '6 Construction',
            parents: ['drive-root-1'],
          }),
          findOrCreateFolder: vi.fn().mockImplementation(async (parentId: string, name: string) => ({
            id: `arch-${name}`,
            name,
            parents: [parentId],
          })),
          move: vi.fn().mockImplementation(async (fileId: string, targetFolderId: string, moveOpts?: { newName?: string }) => ({
            id: fileId,
            name: moveOpts?.newName ?? targetName,
            parents: [targetFolderId],
            mimeType: targetMime,
            webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
          })),
          rename: vi.fn(),
          duplicate: vi.fn().mockImplementation(async (fileId: string, dupOpts?: { targetFolderId?: string; newName?: string }) => {
            const copyId = `${fileId}-review`;
            const buf = storedBuffers.get(fileId);
            if (buf) storedBuffers.set(copyId, buf);
            return {
              id: copyId,
              name: dupOpts?.newName ?? `_${targetName}`,
              parents: dupOpts?.targetFolderId ? [dupOpts.targetFolderId] : ['arch-Submittals'],
              mimeType: targetMime,
              webViewLink: `https://drive.google.com/file/d/${copyId}/view`,
            };
          }),
          searchFiles: vi.fn().mockResolvedValue([]),
          downloadAsBuffer: vi.fn().mockImplementation(async (fileId: string) => {
            const buf = storedBuffers.get(fileId);
            if (!buf) throw new FileNotFoundError(`Missing ${fileId}`);
            return buf;
          }),
          saveBuffer: vi.fn().mockImplementation(async (content: Uint8Array, saveOpts: { action: string; fileId?: string; name?: string }) => {
            const id = saveOpts.action === 'update' ? saveOpts.fileId! : 'sibling-transmittal-1';
            storedBuffers.set(id, content);
            return {
              id,
              name: saveOpts.action === 'create' ? (saveOpts.name ?? 'sibling.pdf') : targetName,
              parents: ['arch-Submittals'],
              mimeType: 'application/pdf',
              webViewLink: `https://drive.google.com/file/d/${id}/view`,
            };
          }),
          uploadStream: vi.fn(),
        };

        const pdfProcessor = new PdfProcessor({
          getMaxInMemoryFileBytes: async () => maxBytes,
        });
        if (cfg.mode === 'encrypted') {
          vi.spyOn(pdfProcessor, 'insertPages').mockRejectedValueOnce(
            new PdfEncryptionError('PDF is encrypted', { sourceRole: 'target' })
          );
        }

        const templateRegistry = new EnvTemplateRegistryAdapter({
          getTemplatesConfig: async () => ({
            submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
          }),
          readEnvVar: (name) =>
            name === 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID' ? confidentialTemplateId : undefined,
        });

        const driveHandler = new DriveActivityHandler(driveService);
        const wrappedMoveHandler: ActivityHandler = {
          canHandle: (a: Activity) => driveHandler.canHandle(a),
          handle: async (a: Activity, ctx?: ActivityExecutionContext) => {
            const out = await driveHandler.handle(a, ctx);
            if (a.id === 'moveOriginal' && out.success !== false) {
              return {
                ...out,
                contextVariables: {
                  ...(out.contextVariables ?? {}),
                  notices: ['Prior archival notice'],
                },
              };
            }
            return out;
          },
        };

        let loggedFileId: string | undefined;
        const writeLogHandler: ActivityHandler = {
          canHandle: (a: Activity) => a.type === 'WRITE_LOG',
          handle: vi.fn().mockImplementation(async (activity: Activity, ctx?: ActivityExecutionContext) => {
            const sourceStepId = activity.payload.fileSourceStepId as string | undefined;
            loggedFileId = sourceStepId
              ? ctx?.stepOutputs[sourceStepId]?.files?.[0]?.id
              : ctx?.files?.[0]?.id;
            return { success: true };
          }),
        };

        const contentEditor = new DocumentContentEditorAdapter({
          driveService,
          pdfProcessor,
          getMaxInMemoryFileBytes: async () => maxBytes,
        });

        const registry = createCustomRegistry([submittalArchSchema]);
        const compiled = createMockCompiledRegistry(registry);
        await compiled.initialize();

        const engine = new ActivityEngine([
          wrappedMoveHandler,
          new DocumentContentActivityHandler({
            contentEditor,
            documentSchemaRegistry: registry,
            templateEvaluator: handlebarsEvaluator,
            templateRegistry,
          }),
          writeLogHandler,
        ]);

        const service = new DocumentService(
          engine,
          registry,
          handlebarsEvaluator,
          compiled,
          {
            validateExistence: vi.fn().mockResolvedValue({
              status: { isValid: true, status: 'valid', matchedTuple: { key: 'Open' } },
              contact: { isValid: true, status: 'valid', matchedTuple: { key: 'MB', name: 'MB' } },
              action: {
                isValid: true,
                status: 'valid',
                matchedTuple: { key: 'REC', name: 'Received', suffix: '', order: '1' },
              },
            }),
          },
          undefined,
        undefined,
          driveService,
          {
            resolveOptionTables: vi.fn().mockResolvedValue({
              csiDivisions: {
                status: 'ready',
                tuples: [{ key: '08', folder: '08 - Openings' }],
              },
            }),
          },
          templateRegistry
        );
        await service.initialize();

        const result = await service.processDocument(
          {
            type: 'submittal-arch',
            space: {
              id: 'proj-1',
              typeId: 'projects',
              name: 'Harborview',
              abstractStorageId: 'drive-root-1',
            },
            sourceFiles: [{ id: 'arch-orig-1', origin: 'drive', name: targetName, mimeType: targetMime }],
            data: {
              status: 'Open',
              section: '081100',
              number: '001',
              revision: '0',
              title: 'Doors',
              date: '261104',
              contact: 'MB',
              action: 'REC',
            },
          },
          'onSubmit'
        );

        return {
          result,
          driveService,
          storedBuffers,
          pdfProcessor,
          writeLogHandler,
          getLoggedFileId: () => loggedFileId,
        };
      };

      for (const mode of ['non_pdf', 'encrypted', 'pure_xfa', 'signed', 'oversized'] as const) {
        const run = await runTrigger({ mode });
        expect(run.result.success, mode).toBe(true);
        if (!run.result.success) continue;

        // Duplicate review copy left untouched (no update on arch-orig-1-review)
        expect(run.driveService.saveBuffer, mode).toHaveBeenCalledTimes(1);
        expect(run.driveService.saveBuffer, mode).toHaveBeenCalledWith(expect.any(Uint8Array), {
          action: 'create',
          targetFolderId: 'arch-Submittals',
          name: '_081100-001-0 Doors - 261104 MB Transmittal.pdf',
          mimeType: 'application/pdf',
        });

        // Step output contains [siblingTransmittalFile]
        expect(run.result.stepOutputs?.insertCoverSheet?.files, mode).toEqual([
          expect.objectContaining({
            id: 'sibling-transmittal-1',
            name: '_081100-001-0 Doors - 261104 MB Transmittal.pdf',
            parentId: 'arch-Submittals',
            mimeType: 'application/pdf',
          }),
        ]);

        // Notices preserved and appended (prior notice + fallback notice), no secret ID leaked
        const notices = run.result.contextVariables?.notices as string[];
        expect(notices, mode).toHaveLength(2);
        expect(notices[0], mode).toBe('Prior archival notice');
        expect(notices[1], mode).toContain('_081100-001-0 Doors - 261104 MB Transmittal.pdf');
        expect(JSON.stringify(run.result), mode).not.toContain(confidentialTemplateId);

        // Sibling Transmittal PDF is editable with Submittal No stamped and zero flattening
        const siblingBytes = run.storedBuffers.get('sibling-transmittal-1')!;
        expect(await run.pdfProcessor.extractFormData(siblingBytes), mode).toEqual({
          'Submittal No': '081100-001-0',
          'Submittal Response': undefined,
          Date: undefined,
          'Reviewed By': undefined,
          REMARKS: undefined,
        });

        // WRITE_LOG still binds to moveOriginal archived original
        expect(run.getLoggedFileId(), mode).toBe('arch-orig-1');
      }

      // Genuinely corrupted PDF still fails fast instead of triggering createSiblingPdf
      const corruptRun = await runTrigger({ mode: 'corrupted' });
      expect(corruptRun.result.success).toBe(false);
      if (!corruptRun.result.success) {
        expect(corruptRun.result.failedStepId).toBe('insertCoverSheet');
        expect(corruptRun.result.workflowName).toBe('SubmittalReceived');
        expect(corruptRun.result.contextVariables?.notices).toEqual(['Prior archival notice']);
      }
      expect(corruptRun.driveService.saveBuffer).not.toHaveBeenCalled();
      expect(corruptRun.writeLogHandler.handle).not.toHaveBeenCalled();
    });
  });

  describe('isFolderOnlyPlaceholderFileLocator and findPrimaryFiledFile', () => {
    it('identifies folder-only placeholders when id matches parentId with folder or undefined mimeType and preserves moved folders or real files', () => {
      expect(
        isFolderOnlyPlaceholderFileLocator({
          id: 'folder-1',
          parentId: 'folder-1',
          mimeType: 'application/vnd.google-apps.folder',
        })
      ).toBe(true);

      expect(
        isFolderOnlyPlaceholderFileLocator({
          id: ' folder-1 ',
          parentId: 'folder-1',
        })
      ).toBe(true);

      expect(
        isFolderOnlyPlaceholderFileLocator({
          id: 'moved-folder-1',
          parentId: 'parent-folder-1',
          mimeType: 'application/vnd.google-apps.folder',
        })
      ).toBe(false);

      expect(
        isFolderOnlyPlaceholderFileLocator({
          id: 'file-1',
          parentId: 'file-1',
          mimeType: 'application/pdf',
        })
      ).toBe(false);

      expect(
        isFolderOnlyPlaceholderFileLocator({
          id: '   ',
          parentId: '   ',
        })
      ).toBe(false);

      const placeholderWithFolderMime: FileLocator = {
        id: 'folder-1',
        name: 'Target Folder',
        parentId: 'folder-1',
        mimeType: 'application/vnd.google-apps.folder',
        uri: 'https://drive.google.com/drive/folders/folder-1',
      };
      const placeholderWithUndefinedMime: FileLocator = {
        id: 'folder-2',
        name: 'Target Folder 2',
        parentId: 'folder-2',
        uri: 'https://drive.google.com/drive/folders/folder-2',
      };
      const movedFolder: FileLocator = {
        id: 'moved-folder-1',
        name: 'Moved Folder',
        parentId: 'parent-folder-1',
        mimeType: 'application/vnd.google-apps.folder',
        uri: 'https://drive.google.com/drive/folders/moved-folder-1',
      };
      const filedPdf: FileLocator = {
        id: 'file-1',
        name: 'Submittal.pdf',
        parentId: 'folder-1',
        mimeType: 'application/pdf',
        uri: 'https://drive.google.com/file/d/file-1/view',
      };

      expect(findPrimaryFiledFile(undefined)).toBeUndefined();
      expect(findPrimaryFiledFile([])).toBeUndefined();
      expect(findPrimaryFiledFile([placeholderWithFolderMime])).toBeUndefined();
      expect(findPrimaryFiledFile([placeholderWithUndefinedMime])).toBeUndefined();
      expect(
        findPrimaryFiledFile([placeholderWithFolderMime, placeholderWithUndefinedMime, filedPdf])
      ).toEqual(filedPdf);
      expect(findPrimaryFiledFile([movedFolder, filedPdf])).toEqual(movedFolder);
    });
  });

  describe('Origin-based sourceFile resolution across all DocumentTypes (#509)', () => {
    it('resolves Drive shortcuts and preserves origin even when maxSourceFiles is undefined (Communication types)', async () => {
      const dispatch = vi.fn().mockResolvedValue({ success: true, files: [] });
      const commType: DocumentType = {
        key: 'communication-project',
        name: 'Project Communication',
        allowEmptySourceFiles: true,
        documentSchema: {
          fields: [{ key: 'subject', name: 'Subject', type: 'string', required: true }],
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'CommWorkflow',
              activitySequence: [{ id: 'step1', type: 'MOVE_FILE', payload: {} }],
            },
          ],
        },
        documentUiSchema: {
          events: {
            onSubmit: { catchAllWorkflow: 'CommWorkflow' },
          },
        },
      };
      const registry = createCustomRegistry([commType]);
      const compiled = createMockCompiledRegistry(registry);
      await compiled.initialize();

      const getFile = vi
        .fn()
        .mockResolvedValueOnce({
          id: 'shortcut-1',
          name: 'Shortcut',
          mimeType: 'application/vnd.google-apps.shortcut',
          shortcutDetails: {
            targetId: 'target-folder-1',
            targetMimeType: 'application/vnd.google-apps.folder',
          },
        })
        .mockResolvedValueOnce({
          id: 'target-folder-1',
          name: 'Submittal Folder',
          mimeType: 'application/vnd.google-apps.folder',
        });

      const driveService = {
        getFile,
      } as unknown as DriveServicePort;

      const service = new DocumentService(
        { dispatch },
        registry,
        defaultEvaluator,
        compiled,
        undefined,
        undefined,
        undefined,
        driveService
      );
      await service.initialize();

      const result = await service.processDocument(
        {
          type: 'communication-project',
          data: { subject: 'Weekly Update' },
          sourceFiles: [
            { id: 'shortcut-1', origin: 'drive', name: 'Shortcut' },
            { id: 'att-1', origin: 'gmail-attachment', name: 'Notes.pdf' },
            { id: 'email-pdf-msg-1', origin: 'email-pdf' },
          ],
        },
        'onSubmit'
      );

      expect(result.success).toBe(true);
      expect(getFile).toHaveBeenCalledTimes(2);
      expect(dispatch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          document: expect.objectContaining({
            sourceFiles: [
              {
                id: 'target-folder-1',
                origin: 'drive',
                name: 'Submittal Folder',
                mimeType: 'application/vnd.google-apps.folder',
              },
              { id: 'att-1', origin: 'gmail-attachment', name: 'Notes.pdf' },
              { id: 'email-pdf-msg-1', origin: 'email-pdf' },
            ],
          }),
        })
      );
    });

    it('fails fast with file-specific deleted/trashed or access-denied errors when driveService.getFile fails', async () => {
      const dispatch = vi.fn();
      const commType: DocumentType = {
        key: 'communication-project',
        name: 'Project Communication',
        allowEmptySourceFiles: true,
        documentSchema: {
          fields: [{ key: 'subject', name: 'Subject', type: 'string', required: true }],
        },
        documentWorkflowConfig: {
          workflows: [
            {
              name: 'CommWorkflow',
              activitySequence: [{ id: 'step1', type: 'MOVE_FILE', payload: {} }],
            },
          ],
        },
        documentUiSchema: {
          events: {
            onSubmit: { catchAllWorkflow: 'CommWorkflow' },
          },
        },
      };
      const registry = createCustomRegistry([commType]);
      const compiled = createMockCompiledRegistry(registry);
      await compiled.initialize();

      const notFoundErr = new Error('404 File not found');
      notFoundErr.name = 'FileNotFoundError';
      const driveService404 = {
        getFile: vi.fn().mockRejectedValue(notFoundErr),
      } as unknown as DriveServicePort;

      const service404 = new DocumentService(
        { dispatch },
        registry,
        defaultEvaluator,
        compiled,
        undefined,
        undefined,
        undefined,
        driveService404
      );
      await service404.initialize();

      const res404 = await service404.processDocument(
        {
          type: 'communication-project',
          data: { subject: 'Test' },
          sourceFiles: [{ id: 'drive-404', origin: 'drive', name: 'MissingReport.pdf' }],
        },
        'onSubmit'
      );
      expect(res404.success).toBe(false);
      if (!res404.success) {
        expect(res404.errors?.[0]).toContain('"MissingReport.pdf" (drive-404)');
        expect(res404.errors?.[0]).toMatch(/deleted or trashed/i);
      }
      expect(dispatch).not.toHaveBeenCalled();

      const driveService403 = {
        getFile: vi.fn().mockRejectedValue(new Error('403 Forbidden: insufficient permissions')),
      } as unknown as DriveServicePort;
      const service403 = new DocumentService(
        { dispatch },
        registry,
        defaultEvaluator,
        compiled,
        undefined,
        undefined,
        undefined,
        driveService403
      );
      await service403.initialize();

      const res403 = await service403.processDocument(
        {
          type: 'communication-project',
          data: { subject: 'Test' },
          sourceFiles: [{ id: 'uploaded-403', origin: 'uploaded' }],
        },
        'onSubmit'
      );
      expect(res403.success).toBe(false);
      if (!res403.success) {
        expect(res403.errors?.[0]).toContain('uploaded-403');
        expect(res403.errors?.[0]).toMatch(/insufficient permissions/i);
      }
    });
  });
});








