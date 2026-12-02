import { describe, it, expect, vi } from 'vitest';
import { ManifestAdapter } from './manifest.adapter';
import type { RawManifestProviderPort } from '../ports';

describe('ManifestAdapter', () => {
  it('resolves document type key when mapping exists in manifest array', async () => {
    const mockProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['schemas/doc1.json', 'schemas/doc2.json'],
      }),
      readParsedSchema: vi.fn().mockImplementation(async (path: string) => {
        if (path === 'schemas/doc1.json') {
          return { key: 'comm-project', name: 'Communication Project', displayName: 'Comm Project' };
        }
        return { key: 'comm-proposal', name: 'Communication Proposal', displayName: 'Comm Proposal' };
      }),
    };

    const adapter = new ManifestAdapter(mockProvider);
    const resolvedByKey = await adapter.resolveDocumentTypeKey('comm-project');
    const resolvedByName = await adapter.resolveDocumentTypeKey('Communication Proposal');
    const resolvedByDisplayName = await adapter.resolveDocumentTypeKey('Comm Project');
    const unknownKey = await adapter.resolveDocumentTypeKey('non-existent');

    expect(resolvedByKey).toBe('comm-project');
    expect(resolvedByName).toBe('comm-proposal');
    expect(resolvedByDisplayName).toBe('comm-project');
    expect(unknownKey).toBe('non-existent');
  });

  it('resolves document type key when mapping is a record/dictionary', async () => {
    const mockProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: {
          'invoice-key': { name: 'Invoice', displayName: 'Client Invoice' },
        },
      }),
      readParsedSchema: vi.fn(),
    };

    const adapter = new ManifestAdapter(mockProvider);
    const resolved = await adapter.resolveDocumentTypeKey('Client Invoice');
    expect(resolved).toBe('invoice-key');
  });

  it('caches document types across multiple calls', async () => {
    const getRawManifest = vi.fn().mockResolvedValue({
      documentTypes: {
        'doc-1': { name: 'Doc 1' },
      },
    });
    const mockProvider: RawManifestProviderPort = {
      getRawManifest,
      readParsedSchema: vi.fn(),
    };

    const adapter = new ManifestAdapter(mockProvider);
    await adapter.getAllDocumentTypes();
    await adapter.getAllDocumentTypes();

    expect(getRawManifest).toHaveBeenCalledTimes(1);
  });

  it('retrieves document and UI schemas from manifest record or array', async () => {
    const mockProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['schemas/doc1.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'doc1',
        documentSchema: { fields: [{ key: 'a' }] },
        documentUiSchema: { fields: { a: { label: 'A' } } },
      }),
    };

    const adapter = new ManifestAdapter(mockProvider);
    const schemas = await adapter.getDocumentTypeSchemas('doc1');

    expect(schemas.docSchema).toEqual({ fields: [{ key: 'a' }] });
    expect(schemas.uiSchema).toEqual({
      fields: { a: { label: 'A' } },
      evaluationOrder: ['a'],
    });

    const empty = await adapter.getDocumentTypeSchemas('non-existent');
    expect(empty).toEqual({});
  });

  it('retrieves allowEmptySourceFiles flag from document type definition', async () => {
    const mockProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['schemas/comm-project.json', 'schemas/invoice.json'],
      }),
      readParsedSchema: vi.fn().mockImplementation(async (path: string) => {
        if (path === 'schemas/comm-project.json') {
          return {
            key: 'comm-project',
            documentSchema: {},
            allowEmptySourceFiles: true,
          };
        }
        return {
          key: 'invoice',
          documentSchema: {},
        };
      }),
    };

    const adapter = new ManifestAdapter(mockProvider);
    const commSchemas = await adapter.getDocumentTypeSchemas('comm-project');
    const invoiceSchemas = await adapter.getDocumentTypeSchemas('invoice');

    expect(commSchemas.allowEmptySourceFiles).toBe(true);
    expect(invoiceSchemas.allowEmptySourceFiles).toBeUndefined();
  });

  it('retrieves maxSourceFiles from document type definition when defined and omits when absent', async () => {
    const mockProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['schemas/submittal-arch.json', 'schemas/comm-project.json'],
      }),
      readParsedSchema: vi.fn().mockImplementation(async (path: string) => {
        if (path === 'schemas/submittal-arch.json') {
          return {
            key: 'submittal-arch',
            documentSchema: {},
            maxSourceFiles: 1,
          };
        }
        return {
          key: 'comm-project',
          documentSchema: {},
          allowEmptySourceFiles: true,
        };
      }),
    };

    const adapter = new ManifestAdapter(mockProvider);
    const submittalSchemas = await adapter.getDocumentTypeSchemas('submittal-arch');
    const commSchemas = await adapter.getDocumentTypeSchemas('comm-project');

    expect(submittalSchemas.maxSourceFiles).toBe(1);
    expect(commSchemas.maxSourceFiles).toBeUndefined();
  });

  it('hydrates once via idempotent, concurrency-safe initialize(), caches getDocumentTypeSchemas, and deepFreezes results', async () => {
    const getRawManifest = vi.fn().mockResolvedValue({
      documentTypes: ['schemas/doc1.json'],
    });
    const readParsedSchema = vi.fn().mockResolvedValue({
      key: 'doc1',
      name: 'Doc 1',
      documentSchema: { fields: [{ key: 'base' }, { key: 'derived' }] },
      documentUiSchema: {
        layout: ['derived', 'base'],
        fields: {
          derived: { computeValue: { var: 'data.base' } },
        },
      },
    });

    const adapter = new ManifestAdapter({ getRawManifest, readParsedSchema });

    await Promise.all([adapter.initialize(), adapter.initialize()]);
    await adapter.initialize();

    expect(getRawManifest).toHaveBeenCalledTimes(1);
    expect(readParsedSchema).toHaveBeenCalledTimes(1);

    const schemas1 = await adapter.getDocumentTypeSchemas('doc1');
    const schemas2 = await adapter.getDocumentTypeSchemas('doc1');
    await adapter.getAllDocumentTypes();

    expect(getRawManifest).toHaveBeenCalledTimes(1);
    expect(readParsedSchema).toHaveBeenCalledTimes(1);
    expect(schemas1).toBe(schemas2);
    expect((schemas1.uiSchema as { evaluationOrder?: string[] }).evaluationOrder).toEqual([
      'base',
      'derived',
    ]);
    expect(Object.isFrozen(schemas1)).toBe(true);
    expect(Object.isFrozen(schemas1.docSchema)).toBe(true);
    expect(Object.isFrozen(schemas1.uiSchema)).toBe(true);
    expect(
      Object.isFrozen((schemas1.uiSchema as { evaluationOrder?: string[] }).evaluationOrder)
    ).toBe(true);
  });

  it('fails fast on circular dependencies in documentUiSchema outside file-read try/catch and allows retry', async () => {
    let shouldCycle = true;
    const mockProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['schemas/cyclic.json'],
      }),
      readParsedSchema: vi.fn().mockImplementation(async () => ({
        key: 'cyclic',
        documentSchema: { fields: [{ key: 'a' }, { key: 'b' }] },
        documentUiSchema: shouldCycle
          ? {
              layout: ['a', 'b'],
              fields: {
                a: { computeValue: { var: 'data.b' } },
                b: { computeValue: { var: 'data.a' } },
              },
            }
          : {
              layout: ['a', 'b'],
              fields: {
                b: { computeValue: { var: 'data.a' } },
              },
            },
      })),
    };

    const adapter = new ManifestAdapter(mockProvider);

    await expect(adapter.initialize()).rejects.toThrow(/Circular dependency detected/);

    shouldCycle = false;
    await expect(adapter.initialize()).resolves.toBeUndefined();
    const schemas = await adapter.getDocumentTypeSchemas('cyclic');
    expect((schemas.uiSchema as { evaluationOrder?: string[] }).evaluationOrder).toEqual(['a', 'b']);
  });
});

