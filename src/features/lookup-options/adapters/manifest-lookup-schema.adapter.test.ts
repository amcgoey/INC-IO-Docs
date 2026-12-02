import { describe, it, expect, vi } from 'vitest';
import { ManifestLookupSchemaAdapter } from './manifest-lookup-schema.adapter';

describe('ManifestLookupSchemaAdapter', () => {
  it('cleans and returns LookupDocumentSchema for matching documentTypeKey', async () => {
    const manifestProvider = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./document-types/comm-proj.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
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
              relativePath: '1 Admin/Communication',
              properties: ['key', 'name'],
            },
          },
          options: {
            direction: [{ key: 'IN', name: 'Incoming' }],
          },
        },
      }),
    };

    const adapter = new ManifestLookupSchemaAdapter(manifestProvider);
    const schema = await adapter.getDocumentSchema('communication-project');

    expect(schema).toEqual({
      fields: [
        {
          key: 'contact',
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
          relativePath: '1 Admin/Communication',
          properties: ['key', 'name'],
        },
      },
      options: {
        direction: [{ key: 'IN', name: 'Incoming' }],
      },
    });
  });

  it('returns undefined when documentTypeKey is not found', async () => {
    const adapter = new ManifestLookupSchemaAdapter({
      getRawManifest: vi.fn().mockResolvedValue({ documentTypes: [] }),
      readParsedSchema: vi.fn(),
    });

    expect(await adapter.getDocumentSchema('missing')).toBeUndefined();
  });

  it('hydrates once on initialize() and deduplicates concurrent initialize() calls', async () => {
    let resolveManifest!: (value: unknown) => void;
    const getRawManifest = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveManifest = resolve;
        })
    );
    const readParsedSchema = vi.fn().mockResolvedValue({
      key: 'communication-project',
      documentSchema: {
        fields: [{ key: 'contact' }],
      },
    });

    const adapter = new ManifestLookupSchemaAdapter({ getRawManifest, readParsedSchema });

    const p1 = adapter.initialize();
    const p2 = adapter.initialize();
    expect(getRawManifest).toHaveBeenCalledTimes(1);

    resolveManifest({ documentTypes: ['./document-types/comm-proj.json'] });
    await Promise.all([p1, p2]);

    // Subsequent initialize() is a no-op
    await adapter.initialize();
    expect(getRawManifest).toHaveBeenCalledTimes(1);
    expect(readParsedSchema).toHaveBeenCalledTimes(1);

    const schema = await adapter.getDocumentSchema('communication-project');
    expect(schema).toEqual({ fields: [{ key: 'contact' }] });
    // Reading after initialize() does not re-read the manifest
    expect(getRawManifest).toHaveBeenCalledTimes(1);
  });

  it('clears initPromise on rejection so a subsequent initialize() call can recover', async () => {
    const getRawManifest = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient manifest read error'))
      .mockResolvedValueOnce({ documentTypes: ['./document-types/comm-proj.json'] });
    const readParsedSchema = vi.fn().mockResolvedValue({
      key: 'communication-project',
      documentSchema: {
        fields: [{ key: 'contact' }],
      },
    });

    const adapter = new ManifestLookupSchemaAdapter({ getRawManifest, readParsedSchema });

    await expect(adapter.initialize()).rejects.toThrow('transient manifest read error');

    await adapter.initialize();
    expect(getRawManifest).toHaveBeenCalledTimes(2);
    expect(await adapter.getDocumentSchema('communication-project')).toEqual({
      fields: [{ key: 'contact' }],
    });
  });

  it('falls back to lazy initialization when getDocumentSchema() is called before initialize()', async () => {
    const getRawManifest = vi.fn().mockResolvedValue({
      documentTypes: ['./document-types/comm-proj.json'],
    });
    const readParsedSchema = vi.fn().mockResolvedValue({
      key: 'communication-project',
      documentSchema: {
        fields: [{ key: 'contact' }],
      },
    });

    const adapter = new ManifestLookupSchemaAdapter({ getRawManifest, readParsedSchema });

    const first = await adapter.getDocumentSchema('communication-project');
    const second = await adapter.getDocumentSchema('communication-project');

    expect(getRawManifest).toHaveBeenCalledTimes(1);
    expect(readParsedSchema).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
  });

  it('returns deeply frozen schemas with stable reference identity', async () => {
    const adapter = new ManifestLookupSchemaAdapter({
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./document-types/comm-proj.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'communication-project',
        documentSchema: {
          fields: [
            {
              key: 'contact',
              options: { source: 'contactFolders', key: 'key' },
            },
          ],
          options: {
            direction: [{ key: 'IN', name: 'Incoming' }],
          },
          optionSources: {
            contactFolders: {
              provider: 'google_drive',
              method: 'list_folders',
              properties: ['key', 'name'],
            },
          },
        },
      }),
    });

    await adapter.initialize();
    const s1 = await adapter.getDocumentSchema('communication-project');
    const s2 = await adapter.getDocumentSchema('communication-project');

    expect(s1).toBeDefined();
    expect(s1).toBe(s2);
    expect(Object.isFrozen(s1)).toBe(true);
    expect(Object.isFrozen(s1!.fields)).toBe(true);
    expect(Object.isFrozen(s1!.fields[0])).toBe(true);
    expect(Object.isFrozen(s1!.fields[0].options)).toBe(true);
    expect(Object.isFrozen(s1!.options)).toBe(true);
    expect(Object.isFrozen(s1!.options!.direction)).toBe(true);
    expect(Object.isFrozen(s1!.options!.direction[0])).toBe(true);
    expect(Object.isFrozen(s1!.optionSources)).toBe(true);
    expect(Object.isFrozen(s1!.optionSources!.contactFolders)).toBe(true);
  });
});
