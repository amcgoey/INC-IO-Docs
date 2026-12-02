import { describe, it, expect, vi } from 'vitest';
import { DocumentSpaceManifestRegistryAdapter } from './document-space-manifest-registry';
import type { RawManifestProviderPort } from '../ports';
import type { DocumentSpaceType } from '../domain';

describe('DocumentSpaceManifestRegistryAdapter', () => {
  const sampleProjectSpace: DocumentSpaceType = {
    id: 'project',
    displayName: 'Project Space',
    spaceSchema: {
      allowedDocumentTypes: ['communication-project'],
    },
    storageConfig: {
      provider: 'google_drive',
      fetchMethod: 'shared_drives',
      paginationLimit: 500,
    },
  };

  const sampleProposalSpace: DocumentSpaceType = {
    id: 'proposal',
    displayName: 'Proposal Space',
    spaceSchema: {
      allowedDocumentTypes: ['proposal-doc'],
    },
    storageConfig: {
      provider: 'google_drive',
      fetchMethod: 'folders',
      parentFolderId: 'root-proposal-folder',
      sharedDriveId: 'drive-456',
      paginationLimit: 250,
    },
  };

  function createMockManifestProvider(manifestData: unknown): RawManifestProviderPort {
    return {
      getRawManifest: vi.fn().mockResolvedValue(manifestData),
    };
  }

  it('hydrates and returns valid DocumentSpaceTypes from raw manifest', async () => {
    const mockProvider = createMockManifestProvider({
      DocumentSpaceTypes: [sampleProjectSpace, sampleProposalSpace],
    });

    const adapter = new DocumentSpaceManifestRegistryAdapter(mockProvider);
    const spaceTypes = await adapter.getDocumentSpaceTypes();

    expect(spaceTypes).toHaveLength(2);
    expect(spaceTypes[0]).toEqual(sampleProjectSpace);
    expect(spaceTypes[1]).toEqual(sampleProposalSpace);
  });

  it('returns empty array when DocumentSpaceTypes is not present in raw manifest', async () => {
    const mockProvider = createMockManifestProvider({
      documentTypes: [],
    });

    const adapter = new DocumentSpaceManifestRegistryAdapter(mockProvider);
    const spaceTypes = await adapter.getDocumentSpaceTypes();

    expect(spaceTypes).toEqual([]);
  });

  it('throws error when a space type does not conform to DocumentSpaceTypeSchema', async () => {
    const mockProvider = createMockManifestProvider({
      DocumentSpaceTypes: [
        {
          id: 'invalid-space',
          // missing displayName and spaceSchema
          storageConfig: {
            provider: 'google_drive',
            fetchMethod: 'invalid_fetch_method',
          },
        },
      ],
    });

    const adapter = new DocumentSpaceManifestRegistryAdapter(mockProvider);
    await expect(adapter.getDocumentSpaceTypes()).rejects.toThrow(
      /Invalid DocumentSpaceType schema/i
    );
  });

  it('hydrates evaluationOrder on spaceUiSchema when fields with computeValue are present', async () => {
    const rawSpace = {
      id: 'computed-space',
      displayName: 'Computed Space',
      spaceSchema: {
        allowedDocumentTypes: ['sample-doc'],
      },
      storageConfig: { provider: 'google_drive' },
      spaceUiSchema: {
        layout: ['base', 'derived'],
        fields: {
          base: { label: 'Base' },
          derived: {
            label: 'Derived',
            computeValue: { cat: [{ var: 'data.base' }, ' extra'] },
          },
        },
      },
    };
    const mockProvider = createMockManifestProvider({
      DocumentSpaceTypes: [rawSpace],
    });

    const mockEnsurer = vi.fn().mockImplementation((spaceUi) => {
      spaceUi.evaluationOrder = ['base', 'derived'];
      return spaceUi;
    });
    const adapter = new DocumentSpaceManifestRegistryAdapter(mockProvider, mockEnsurer);
    const spaceTypes = await adapter.getDocumentSpaceTypes();

    expect(spaceTypes).toHaveLength(1);
    expect(
      (spaceTypes[0].spaceUiSchema as { evaluationOrder?: string[] })?.evaluationOrder
    ).toEqual(['base', 'derived']);
    expect(
      (rawSpace.spaceUiSchema as { evaluationOrder?: string[] }).evaluationOrder
    ).toBeUndefined();
  });

  it('throws error when spaceUiSchema contains circular dependencies', async () => {
    const mockProvider = createMockManifestProvider({
      DocumentSpaceTypes: [
        {
          id: 'cyclic-space',
          displayName: 'Cyclic Space',
          spaceSchema: {
            allowedDocumentTypes: ['sample-doc'],
          },
          storageConfig: { provider: 'google_drive' },
          spaceUiSchema: {
            fields: {
              f1: { computeValue: { var: 'data.f2' } },
              f2: { computeValue: { var: 'data.f1' } },
            },
          },
        },
      ],
    });

    const mockEnsurer = vi.fn().mockImplementation(() => {
      throw new Error('Circular dependency detected');
    });
    const adapter = new DocumentSpaceManifestRegistryAdapter(mockProvider, mockEnsurer);
    await expect(adapter.getDocumentSpaceTypes()).rejects.toThrow(
      /Invalid DocumentSpaceType UI schema "cyclic-space": Circular dependency detected/
    );
  });

  it('initialize() eagerly hydrates and deep-freezes DocumentSpaceTypes once (idempotent)', async () => {
    const mockProvider = createMockManifestProvider({
      DocumentSpaceTypes: [
        {
          ...sampleProjectSpace,
          spaceUiSchema: {
            layout: ['spaceName'],
            fields: { spaceName: { label: 'Space Name' } },
          },
        },
      ],
    });

    const adapter = new DocumentSpaceManifestRegistryAdapter(mockProvider);
    await adapter.initialize();
    await adapter.initialize();

    const first = await adapter.getDocumentSpaceTypes();
    const second = await adapter.getDocumentSpaceTypes();

    expect(mockProvider.getRawManifest).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first[0])).toBe(true);
    expect(Object.isFrozen(first[0].spaceSchema.allowedDocumentTypes)).toBe(true);
    expect(Object.isFrozen(first[0].spaceUiSchema)).toBe(true);
  });

  it('deduplicates concurrent initialize() calls and clears initPromise on rejection for retry', async () => {
    let shouldFail = true;
    let resolveDeferred: ((value: unknown) => void) | undefined;
    const getRawManifest = vi.fn().mockImplementation(() => {
      if (shouldFail) {
        return Promise.reject(new Error('Transient manifest failure'));
      }
      return new Promise((resolve) => {
        resolveDeferred = resolve;
      });
    });

    const adapter = new DocumentSpaceManifestRegistryAdapter({ getRawManifest });

    await expect(Promise.all([adapter.initialize(), adapter.initialize()])).rejects.toThrow(
      'Transient manifest failure'
    );
    expect(getRawManifest).toHaveBeenCalledTimes(1);

    shouldFail = false;
    const p1 = adapter.initialize();
    const p2 = adapter.initialize();
    await Promise.resolve();
    resolveDeferred?.({ DocumentSpaceTypes: [sampleProjectSpace] });
    await Promise.all([p1, p2]);

    expect(getRawManifest).toHaveBeenCalledTimes(2);
    const spaceTypes = await adapter.getDocumentSpaceTypes();
    expect(spaceTypes).toHaveLength(1);
    expect(Object.isFrozen(spaceTypes)).toBe(true);
  });

  it('supports lazy fallback when getDocumentSpaceTypes() is called without prior initialize()', async () => {
    const mockProvider = createMockManifestProvider({
      DocumentSpaceTypes: [sampleProjectSpace],
    });

    const adapter = new DocumentSpaceManifestRegistryAdapter(mockProvider);
    const first = await adapter.getDocumentSpaceTypes();
    const second = await adapter.getDocumentSpaceTypes();

    expect(mockProvider.getRawManifest).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
  });
});

