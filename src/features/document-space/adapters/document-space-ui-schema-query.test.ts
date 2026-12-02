import { describe, it, expect, vi } from 'vitest';
import { DocumentSpaceUiSchemaQueryAdapter } from './document-space-ui-schema-query';
import { DocumentSpaceManifestRegistryAdapter } from './document-space-manifest-registry';
import type { DocumentSpaceManifestRegistryPort, RawManifestProviderPort } from '../ports';

describe('DocumentSpaceUiSchemaQueryAdapter', () => {
  it('returns undefined if registry has no DocumentSpaceTypes', async () => {
    const mockRegistry: DocumentSpaceManifestRegistryPort = {
      getDocumentSpaceTypes: vi.fn().mockResolvedValue([]),
    };

    const adapter = new DocumentSpaceUiSchemaQueryAdapter(mockRegistry);
    const result = await adapter.getSpaceUiSchema('non-existent');

    expect(result).toBeUndefined();
    expect(mockRegistry.getDocumentSpaceTypes).toHaveBeenCalledOnce();
  });

  it('returns SpaceUiSchema directly from hydrated DocumentSpaceManifestRegistryPort snapshot', async () => {
    const frozenUiSchema = Object.freeze({
      layout: Object.freeze(['spaceName']),
      fields: Object.freeze({
        spaceName: Object.freeze({ widget: 'textInput', label: 'Custom Space Name' }),
      }),
    });
    const mockRegistry: DocumentSpaceManifestRegistryPort = {
      getDocumentSpaceTypes: vi.fn().mockResolvedValue([
        {
          id: 'space-alpha',
          displayName: 'Alpha Space',
          spaceSchema: { allowedDocumentTypes: ['doc-a'] },
          storageConfig: { provider: 'google_drive' },
          spaceUiSchema: frozenUiSchema,
        },
      ]),
    };

    const adapter = new DocumentSpaceUiSchemaQueryAdapter(mockRegistry);
    const result = await adapter.getSpaceUiSchema('space-alpha');

    expect(result).toBe(frozenUiSchema);
    expect(result?.layout).toEqual(['spaceName']);
    expect(result?.fields?.spaceName?.label).toBe('Custom Space Name');
  });

  it('returns undefined if spaceUiSchema is not present on space type', async () => {
    const mockRegistry: DocumentSpaceManifestRegistryPort = {
      getDocumentSpaceTypes: vi.fn().mockResolvedValue([
        {
          id: 'space-beta',
          displayName: 'Beta Space',
          spaceSchema: { allowedDocumentTypes: ['doc-b'] },
          storageConfig: { provider: 'google_drive' },
        },
      ]),
    };

    const adapter = new DocumentSpaceUiSchemaQueryAdapter(mockRegistry);
    const result = await adapter.getSpaceUiSchema('space-beta');

    expect(result).toBeUndefined();
  });

  it('reads precomputed evaluationOrder from DocumentSpaceManifestRegistryAdapter without duplicate manifest reads', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        DocumentSpaceTypes: [
          {
            id: 'space-computed',
            displayName: 'Computed Space',
            spaceSchema: { allowedDocumentTypes: ['doc-c'] },
            storageConfig: { provider: 'google_drive' },
            spaceUiSchema: {
              layout: ['base', 'derived'],
              fields: {
                base: { widget: 'textInput', label: 'Base' },
                derived: {
                  widget: 'textInput',
                  label: 'Derived',
                  computeValue: { cat: [{ var: 'data.base' }, '-ext'] },
                },
              },
            },
          },
        ],
      }),
    };

    const mockEnsurer = vi.fn().mockImplementation((spaceUi) => {
      spaceUi.evaluationOrder = ['base', 'derived'];
      return spaceUi;
    });

    const registry = new DocumentSpaceManifestRegistryAdapter(mockManifestProvider, mockEnsurer);
    await registry.initialize();

    const adapter = new DocumentSpaceUiSchemaQueryAdapter(registry);
    const result1 = await adapter.getSpaceUiSchema('space-computed');
    const result2 = await adapter.getSpaceUiSchema('space-computed');

    expect(result1).toBeDefined();
    expect(result1).toBe(result2);
    expect(Object.isFrozen(result1)).toBe(true);
    expect(mockEnsurer).toHaveBeenCalledTimes(1);
    expect(mockManifestProvider.getRawManifest).toHaveBeenCalledTimes(1);
    expect(result1?.evaluationOrder).toEqual(['base', 'derived']);
  });
});
