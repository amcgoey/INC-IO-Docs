import { describe, it, expect, vi } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import {
  FormSchemaType,
  type FormSchema,
  DynamicValidationQuerySchema,
  DynamicValidationStatusSchema,
  DynamicValidationResultSchema,
  DynamicValidationContextSchema,
  SourceFileSchema,
  type SourceFile,
  OPTION_NOT_FOUND_MSG,
  type SourceFileHydratorPort,
  VALIDATION_TIMEOUT_MSG,
  type DocumentDynamicValidationPort,
  type DynamicValidationQuery,
  type DynamicValidationStatus,
  type DynamicValidationResult,
  type DynamicValidationContext,
  DocumentOptionTableStatusSchema,
  DocumentOptionTableResolutionSchema,
  DocumentOptionTableContextSchema,
  validatePrimaryTargetId,
  type DocumentOptionTablePort,
  type DocumentOptionTableResolution,
} from './ports';

describe('Document Ports & DTOs', () => {
  it('FormSchemaType validates FormSchema definitions', () => {
    expect(FormSchemaType).toBeDefined();
    const validFormSchema: FormSchema = {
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
    expect(Value.Check(FormSchemaType, validFormSchema)).toBe(true);
  });

  it('FormSchemaType validates FormSchema definitions with allowEmptySourceFiles', () => {
    const formSchemaWithAllowEmpty: FormSchema = {
      key: 'comm-project',
      name: 'Communication Project',
      documentSchema: { fields: [] },
      allowEmptySourceFiles: true,
    };
    expect(Value.Check(FormSchemaType, formSchemaWithAllowEmpty)).toBe(true);
    expect(formSchemaWithAllowEmpty.allowEmptySourceFiles).toBe(true);
  });

  it('FormSchemaType validates FormSchema definitions with maxSourceFiles', () => {
    const formSchemaWithMax: FormSchema = {
      key: 'submittal-arch',
      name: 'Submittal Arch',
      documentSchema: { fields: [] },
      maxSourceFiles: 1,
    };
    expect(Value.Check(FormSchemaType, formSchemaWithMax)).toBe(true);
    expect(formSchemaWithMax.maxSourceFiles).toBe(1);
    expect(Value.Check(FormSchemaType, { ...formSchemaWithMax, maxSourceFiles: 0 })).toBe(false);
  });


  it('FormSchemaType validates FormSchema definitions without optional documentUiSchema', () => {
    const validFormSchema: FormSchema = {
      key: 'rfi',
      name: 'RFI Document',
      documentSchema: {
        fields: [
          {
            key: 'subject',
            name: 'Subject',
            type: 'string',
            required: true,
          },
        ],
      },
    };
    expect(Value.Check(FormSchemaType, validFormSchema)).toBe(true);
  });

  it('DocumentDynamicValidationPort satisfies interface contract', async () => {
    const port: DocumentDynamicValidationPort = {
      validateExistence: async (
        queries: DynamicValidationQuery[],
        context: DynamicValidationContext
      ): Promise<Record<string, DynamicValidationResult>> => {
        const results: Record<string, DynamicValidationResult> = {};
        for (const q of queries) {
          results[q.sourceKey] = { isValid: Boolean(context.spaceId) };
        }
        return results;
      },
    };

    const res = await port.validateExistence(
      [
        {
          sourceKey: 'contactFolders',
          fieldKey: 'contact',
          valueToValidate: 'Acme',
          queryId: 'contactFolders',
        },
      ],
      { spaceId: 'space-123' }
    );

    expect(res.contactFolders.isValid).toBe(true);
  });

  it('validates DynamicValidationQuerySchema with Value.Check', () => {
    const validQuery: DynamicValidationQuery = {
      sourceKey: 'contactFolders',
      fieldKey: 'contact',
      valueToValidate: 'Acme',
      queryId: 'field_1',
    };
    expect(Value.Check(DynamicValidationQuerySchema, validQuery)).toBe(true);

    const missingQueryId = {
      sourceKey: 'contactFolders',
      valueToValidate: 'Acme',
    };
    expect(Value.Check(DynamicValidationQuerySchema, missingQueryId)).toBe(false);

    const invalidQuery = {
      sourceKey: 123,
      valueToValidate: true,
      queryId: 456,
    };
    expect(Value.Check(DynamicValidationQuerySchema, invalidQuery)).toBe(false);
  });

  it('validates DynamicValidationStatusSchema with Value.Check', () => {
    const statuses: DynamicValidationStatus[] = [
      'valid',
      'missing_space',
      'path_not_found',
      'ambiguous_path',
      'option_not_found',
      'ambiguous_option',
      'timeout',
      'error',
    ];
    for (const status of statuses) {
      expect(Value.Check(DynamicValidationStatusSchema, status)).toBe(true);
    }
    expect(Value.Check(DynamicValidationStatusSchema, 'invalid_status')).toBe(false);
  });

  it('validates DynamicValidationResultSchema with Value.Check', () => {
    const validResult: DynamicValidationResult = {
      isValid: false,
      errorMessage: 'Option not found.',
    };
    expect(Value.Check(DynamicValidationResultSchema, validResult)).toBe(true);

    const structuredResult: DynamicValidationResult = {
      isValid: false,
      status: 'path_not_found',
      targetPath: '1 Admin/Communication',
    };
    expect(Value.Check(DynamicValidationResultSchema, structuredResult)).toBe(true);

    const invalidResult = {
      isValid: 'not-a-boolean',
    };
    expect(Value.Check(DynamicValidationResultSchema, invalidResult)).toBe(false);

    const invalidStatusResult = {
      isValid: false,
      status: 'non_existent_status',
    };
    expect(Value.Check(DynamicValidationResultSchema, invalidStatusResult)).toBe(false);
  });

  it('validates DynamicValidationContextSchema with Value.Check', () => {
    const validContext: DynamicValidationContext = {
      spaceId: 'sp-1',
      formData: { name: 'Test' },
    };
    expect(Value.Check(DynamicValidationContextSchema, validContext)).toBe(true);

    const emptyContext: DynamicValidationContext = {};
    expect(Value.Check(DynamicValidationContextSchema, emptyContext)).toBe(true);
  });

  it('exports standard validation messages', () => {
    expect(OPTION_NOT_FOUND_MSG).toBe('Option not found.');
    expect(VALIDATION_TIMEOUT_MSG).toBe('Validation timed out.');
  });

  it('re-exports SourceFileSchema and validates SourceFile shape', () => {
    expect(SourceFileSchema).toBeDefined();

    const validSourceFile: SourceFile = {
      id: 'file-xyz-99',
      name: 'invoice.pdf',
      mimeType: 'application/pdf',
      origin: 'drive',
    };
    expect(Value.Check(SourceFileSchema, validSourceFile)).toBe(true);

    const missingOrigin = {
      id: 'file-xyz-99',
      name: 'invoice.pdf',
      mimeType: 'application/pdf',
    };
    expect(Value.Check(SourceFileSchema, missingOrigin)).toBe(false);

    const invalidOrigin = {
      id: 'file-xyz-99',
      origin: 'unknown-origin',
    };
    expect(Value.Check(SourceFileSchema, invalidOrigin)).toBe(false);

    const invalidSourceFile = {
      name: 'invoice.pdf',
      origin: 'drive',
    };
    expect(Value.Check(SourceFileSchema, invalidSourceFile)).toBe(false);
  });

  it('SourceFileHydratorPort satisfies interface contract', async () => {
    const hydrator: SourceFileHydratorPort = {
      hydrate: async (files: SourceFile[]) => {
        return files.map((f) => ({ ...f, content: new Uint8Array([1, 2, 3]) }));
      },
    };

    const result = await hydrator.hydrate([{ id: 'file-1', origin: 'drive', name: 'test.pdf' }]);
    expect(result).toHaveLength(1);
    expect(result[0].content).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('DocumentOptionTablePort and schemas satisfy interface contract', async () => {
    expect(Value.Check(DocumentOptionTableStatusSchema, 'ready')).toBe(true);
    expect(Value.Check(DocumentOptionTableStatusSchema, 'config_error')).toBe(true);
    expect(Value.Check(DocumentOptionTableStatusSchema, 'bogus')).toBe(false);

    const resolution: DocumentOptionTableResolution = {
      status: 'ready',
      tuples: [{ key: '07', folder: '07 Thermal and Moisture Protection' }],
    };
    expect(Value.Check(DocumentOptionTableResolutionSchema, resolution)).toBe(true);
    expect(
      Value.Check(DocumentOptionTableContextSchema, {
        spaceId: 'sp-1',
        documentTypeKey: 'submittal-arch',
      })
    ).toBe(true);

    const port: DocumentOptionTablePort = {
      resolveOptionTables: async (sourceKeys) => ({
        [sourceKeys[0]]: resolution,
      }),
    };
    const resolved = await port.resolveOptionTables(['csiDivisions'], {
      documentTypeKey: 'submittal-arch',
    });
    expect(resolved.csiDivisions.tuples[0].folder).toBe('07 Thermal and Moisture Protection');
  });

  it('validatePrimaryTargetId validates non-empty non-whitespace strings and compiles lazily once', async () => {
    expect(validatePrimaryTargetId(undefined, 'TestCaller')).toBeUndefined();
    expect(validatePrimaryTargetId('file-123', 'TestCaller')).toBe('file-123');
    expect(() => validatePrimaryTargetId('', 'TestCaller')).toThrow(
      /TestCaller: primaryTargetId must be a non-empty string/
    );
    expect(() => validatePrimaryTargetId('   ', 'TestCaller')).toThrow(
      /TestCaller: primaryTargetId must be a non-empty string/
    );
    expect(() => validatePrimaryTargetId(123, 'TestCaller')).toThrow(
      /TestCaller: primaryTargetId must be a non-empty string/
    );

    vi.resetModules();
    const { TypeCompiler } = await import('@sinclair/typebox/compiler');
    const compileSpy = vi.spyOn(TypeCompiler, 'Compile');

    const freshPorts = await import('./ports.js');
    expect(compileSpy).not.toHaveBeenCalled();

    expect(freshPorts.validatePrimaryTargetId(undefined, 'FreshCaller')).toBeUndefined();
    expect(compileSpy).not.toHaveBeenCalled();

    expect(freshPorts.validatePrimaryTargetId('target-1', 'FreshCaller')).toBe('target-1');
    expect(compileSpy).toHaveBeenCalledTimes(1);
    expect(compileSpy).toHaveBeenCalledWith(freshPorts.PrimaryTargetIdSchema);

    expect(freshPorts.validatePrimaryTargetId('target-2', 'FreshCaller')).toBe('target-2');
    expect(() => freshPorts.validatePrimaryTargetId('  ', 'FreshCaller')).toThrow(
      /FreshCaller: primaryTargetId must be a non-empty string/
    );
    expect(compileSpy).toHaveBeenCalledTimes(1);

    compileSpy.mockRestore();
  });
});

