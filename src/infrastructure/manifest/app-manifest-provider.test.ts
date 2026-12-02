import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  AppManifestProvider,
  createMaxInMemoryFileBytesProvider,
  DEFAULT_MAX_IN_MEMORY_FILE_BYTES,
  SheetsConfigurationSchema,
  WorkspaceConfigurationSchema,
} from './app-manifest-provider';

describe('AppManifestProvider', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'app-manifest-test-'));
    vi.unstubAllEnvs();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('throws an error if neither options.manifestPath nor APP_MANIFEST_PATH is set', () => {
    delete process.env.APP_MANIFEST_PATH;
    expect(() => new AppManifestProvider()).toThrow(
      /Manifest path is not defined. Please provide options.manifestPath or set the APP_MANIFEST_PATH environment variable./
    );
  });

  it('resolves manifest strictly from APP_MANIFEST_PATH environment variable', async () => {
    const manifestPath = path.join(tempDir, 'env-manifest.json');
    await fs.writeFile(manifestPath, JSON.stringify({ documentTypes: [] }), 'utf-8');
    vi.stubEnv('APP_MANIFEST_PATH', manifestPath);

    const provider = new AppManifestProvider();
    const manifest = await provider.getRawManifest();
    expect(manifest).toEqual({ documentTypes: [] });
  });

  it('prefers options.manifestPath over APP_MANIFEST_PATH environment variable', async () => {
    const optManifestPath = path.join(tempDir, 'opt-manifest.json');
    await fs.writeFile(optManifestPath, JSON.stringify({ documentTypes: ['opt'] }), 'utf-8');
    const envManifestPath = path.join(tempDir, 'env-manifest.json');
    await fs.writeFile(envManifestPath, JSON.stringify({ documentTypes: ['env'] }), 'utf-8');
    vi.stubEnv('APP_MANIFEST_PATH', envManifestPath);

    const provider = new AppManifestProvider({ manifestPath: optManifestPath });
    const manifest = await provider.getRawManifest();
    expect(manifest).toEqual({ documentTypes: ['opt'] });
  });

  it('throws an error if manifest file does not exist via options.manifestPath', async () => {
    const nonExistentPath = path.join(tempDir, 'missing-opt-manifest.json');
    const provider = new AppManifestProvider({ manifestPath: nonExistentPath });
    await expect(provider.getRawManifest()).rejects.toThrow(/Failed to read manifest file/i);
  });

  it('throws an error if manifest file does not exist via APP_MANIFEST_PATH', async () => {
    const nonExistentPath = path.join(tempDir, 'missing-env-manifest.json');
    vi.stubEnv('APP_MANIFEST_PATH', nonExistentPath);
    const provider = new AppManifestProvider();
    await expect(provider.getRawManifest()).rejects.toThrow(/Failed to read manifest file/i);
  });

  it('throws an error if manifest file contains malformed JSON', async () => {
    const manifestPath = path.join(tempDir, 'manifest.json');
    await fs.writeFile(manifestPath, '{ malformed json: true }', 'utf-8');

    const provider = new AppManifestProvider({ manifestPath });
    await expect(provider.getRawManifest()).rejects.toThrow(/invalid json/i);
  });

  it('throws an error if manifest structure is invalid (missing documentTypes array)', async () => {
    const manifestPath = path.join(tempDir, 'manifest.json');
    await fs.writeFile(manifestPath, JSON.stringify({ wrongField: [] }), 'utf-8');

    const provider = new AppManifestProvider({ manifestPath });
    await expect(provider.getRawManifest()).rejects.toThrow(/invalid manifest/i);
  });

  describe('readParsedSchema', () => {
    it('reads and parses schema file relative to manifest directory', async () => {
      const manifestPath = path.join(tempDir, 'sub', 'manifest.json');
      const schemaRelPath = './schemas/test.json';
      const schemaFullPath = path.join(tempDir, 'sub', 'schemas', 'test.json');
      await fs.mkdir(path.join(tempDir, 'sub', 'schemas'), { recursive: true });
      await fs.writeFile(schemaFullPath, '{"key": "test"}', 'utf-8');

      const provider = new AppManifestProvider({ manifestPath });
      const content = await provider.readParsedSchema(schemaRelPath);
      expect(content).toEqual({ key: 'test' });
    });

    it('throws error if schema file cannot be read', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      const provider = new AppManifestProvider({ manifestPath });
      await expect(provider.readParsedSchema('./missing.json')).rejects.toThrow(
        /failed to read documenttype file/i
      );
    });

    it('throws error if schema file contains malformed JSON', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      const schemaRelPath = './schemas/invalid.json';
      const schemaFullPath = path.join(tempDir, 'schemas', 'invalid.json');
      await fs.mkdir(path.join(tempDir, 'schemas'), { recursive: true });
      await fs.writeFile(schemaFullPath, '{ not valid json }', 'utf-8');

      const provider = new AppManifestProvider({ manifestPath });
      await expect(provider.readParsedSchema(schemaRelPath)).rejects.toThrow(
        /invalid json/i
      );
    });
  });

  describe('getRawManifest', () => {
    it('returns raw parsed manifest object and caches it', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      const rawData = {
        documentTypes: ['./schemas/test.json'],
        configuration: {
          sheets: {},
        },
      };
      await fs.writeFile(manifestPath, JSON.stringify(rawData), 'utf-8');

      const provider = new AppManifestProvider({ manifestPath });
      const manifest = await provider.getRawManifest();
      expect(manifest).toEqual(rawData);

      // Mutate file on disk to confirm caching
      await fs.writeFile(manifestPath, JSON.stringify({ documentTypes: [] }), 'utf-8');
      const cached = await provider.getRawManifest();
      expect(cached).toEqual(rawData);
    });
  });

  describe('Configuration Provider', () => {
    it('exposes defaultDocumentType, defaultDocumentSpaceType, and timeZone on WorkspaceConfigurationSchema', () => {
      const keys = Object.keys(WorkspaceConfigurationSchema.properties);
      expect(keys.sort()).toEqual(['defaultDocumentSpaceType', 'defaultDocumentType', 'timeZone']);
    });

    it('exposes only maxRetries, initialDelayMs, and backoffFactor on SheetsConfigurationSchema', () => {
      const keys = Object.keys(SheetsConfigurationSchema.properties);
      expect(keys.sort()).toEqual(['backoffFactor', 'initialDelayMs', 'maxRetries']);
    });

    it('loads and returns drive and workspace configuration when defined in manifest', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            workspace: {
              defaultDocumentSpaceType: 'projects',
              defaultDocumentType: 'custom-type',
              timeZone: 'America/New_York',
            },
            drive: {
              defaultFolderName: 'SpecialFolder',
              maxRetries: 5,
              initialDelayMs: 2000,
              backoffFactor: 3,
            },
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });

      const driveConfig = await provider.getDriveConfig();
      expect(driveConfig).toEqual({
        defaultFolderName: 'SpecialFolder',
        maxRetries: 5,
        initialDelayMs: 2000,
        backoffFactor: 3,
      });

      const wsConfig = await provider.getWorkspaceConfig();
      expect(wsConfig).toEqual({
        defaultDocumentSpaceType: 'projects',
        defaultDocumentType: 'custom-type',
        timeZone: 'America/New_York',
      });
    });

    it('loads and returns sheets configuration when defined in manifest', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            sheets: {
              maxRetries: 4,
              initialDelayMs: 500,
              backoffFactor: 2,
            },
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });

      const sheetsConfig = await provider.getSheetsConfig();
      expect(sheetsConfig).toEqual({
        maxRetries: 4,
        initialDelayMs: 500,
        backoffFactor: 2,
      });
    });

    it('preserves configuration.documentLog and DocumentSpaceTypes[].documentLog in getRawManifest()', async () => {
      const manifestPath = path.join(tempDir, 'document-log-manifest.json');
      const rawData = {
        documentTypes: ['./document-types/submittal-arch.json'],
        configuration: {
          sheets: {
            maxRetries: 3,
          },
          documentLog: {
            preferredFolderPath: '1 Admin',
            fileNameContains: 'Document Log',
            excludePrefixes: ['Copy of '],
            excludeSubstrings: ['Template'],
            templateSpreadsheetId: 'template-123',
            copyNameTemplate: '{{DocumentSpace.name}} Document Log',
          },
        },
        DocumentSpaceTypes: [
          {
            id: 'projects',
            displayName: 'Projects',
            documentLog: {
              preferredFolderPath: '00 Admin',
            },
          },
        ],
      };
      await fs.writeFile(manifestPath, JSON.stringify(rawData), 'utf-8');

      const provider = new AppManifestProvider({ manifestPath });

      expect(await provider.getSheetsConfig()).toEqual({ maxRetries: 3 });
      expect(await provider.getRawManifest()).toEqual(rawData);
    });

    it('retains configuration.templates through Value.Clean, exposes getTemplatesConfig(), and rejects blank env var names (#379)', async () => {
      const manifestPath = path.join(tempDir, 'templates-manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            templates: {
              submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
            },
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });
      await expect(provider.getTemplatesConfig()).resolves.toEqual({
        submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
      });

      const invalidManifestPath = path.join(tempDir, 'invalid-templates-manifest.json');
      await fs.writeFile(
        invalidManifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            templates: {
              submittalCoverSheet: '   ',
            },
          },
        }),
        'utf-8'
      );

      const invalidProvider = new AppManifestProvider({ manifestPath: invalidManifestPath });
      await expect(invalidProvider.getTemplatesConfig()).rejects.toThrow(/templates/i);
    });

    it('loads production assets/manifest.json without legacy sheets defaultHeaderRangeName or defaultDataRangeName keys', async () => {
      const prodManifestPath = path.resolve(__dirname, '../../../assets/manifest.json');
      const provider = new AppManifestProvider({ manifestPath: prodManifestPath });
      const rawManifest = (await provider.getRawManifest()) as {
        configuration?: { sheets?: Record<string, unknown> };
      };
      if (rawManifest.configuration?.sheets !== undefined) {
        expect(rawManifest.configuration.sheets).not.toHaveProperty('defaultHeaderRangeName');
        expect(rawManifest.configuration.sheets).not.toHaveProperty('defaultDataRangeName');
      }
      const sheetsConfig = await provider.getSheetsConfig();
      if (sheetsConfig !== undefined) {
        expect(sheetsConfig).not.toHaveProperty('defaultHeaderRangeName');
        expect(sheetsConfig).not.toHaveProperty('defaultDataRangeName');
      }
    });

    it('returns undefined for drive/workspace/sheets configs when configuration block is absent in manifest', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(manifestPath, JSON.stringify({ documentTypes: [] }), 'utf-8');

      const provider = new AppManifestProvider({ manifestPath });

      const driveConfig = await provider.getDriveConfig();
      expect(driveConfig).toBeUndefined();

      const wsConfig = await provider.getWorkspaceConfig();
      expect(wsConfig).toBeUndefined();

      const sheetsConfig = await provider.getSheetsConfig();
      expect(sheetsConfig).toBeUndefined();
    });

    it('caches configuration so subsequent calls do not re-read from disk', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            workspace: { defaultDocumentType: 'Initial Type' },
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });

      const wsConfig1 = await provider.getWorkspaceConfig();
      expect(wsConfig1?.defaultDocumentType).toBe('Initial Type');

      // Mutate file on disk to verify cache is used
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: { workspace: { defaultDocumentType: 'Mutated Type' } },
        }),
        'utf-8'
      );

      const wsConfig2 = await provider.getWorkspaceConfig();
      expect(wsConfig2?.defaultDocumentType).toBe('Initial Type');
    });

    it('throws error when manifest contains invalid configuration types', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            drive: {
              maxRetries: 'five', // invalid type
            },
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });

      await expect(provider.getDriveConfig()).rejects.toThrow(/invalid manifest/i);
    });

    it('loads manifest with optional aliases mapping', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          aliases: {
            contacts: 'assets/aliases/contacts.json',
            vendors: 'assets/aliases/vendors.json',
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });
      const rawManifest = await provider.getRawManifest() as { aliases?: Record<string, string> };
      expect(rawManifest.aliases).toEqual({
        contacts: 'assets/aliases/contacts.json',
        vendors: 'assets/aliases/vendors.json',
      });
    });

    it('fails fast on load when configuration.workspace.timeZone is invalid even with empty documentTypes', async () => {
      const manifestPath = path.join(tempDir, 'invalid-tz-manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            workspace: {
              timeZone: 'Mars/Olympus_Mons',
            },
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });
      await expect(provider.getRawManifest()).rejects.toThrow(/timeZone/i);
    });

    it('fails fast on load when configuration.workspace.timeZone is empty or whitespace', async () => {
      const manifestPath = path.join(tempDir, 'empty-tz-manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            workspace: {
              timeZone: '   ',
            },
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });
      await expect(provider.getWorkspaceConfig()).rejects.toThrow(/timeZone/i);
    });

    it('defaults maxInMemoryFileBytes to 200 MB when omitted and retains manifest override', async () => {
      expect(DEFAULT_MAX_IN_MEMORY_FILE_BYTES).toBe(200 * 1024 * 1024);

      const defaultManifestPath = path.join(tempDir, 'default-limit-manifest.json');
      await fs.writeFile(
        defaultManifestPath,
        JSON.stringify({ documentTypes: [] }),
        'utf-8'
      );
      const defaultProvider = new AppManifestProvider({ manifestPath: defaultManifestPath });
      await expect(defaultProvider.getMaxInMemoryFileBytes()).resolves.toBe(
        200 * 1024 * 1024
      );

      const customManifestPath = path.join(tempDir, 'custom-limit-manifest.json');
      await fs.writeFile(
        customManifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            maxInMemoryFileBytes: 50 * 1024 * 1024,
          },
        }),
        'utf-8'
      );
      const customProvider = new AppManifestProvider({ manifestPath: customManifestPath });
      await expect(customProvider.getMaxInMemoryFileBytes()).resolves.toBe(
        50 * 1024 * 1024
      );
    });

    it('honors MAX_IN_MEMORY_FILE_BYTES environment variable override and rejects invalid values', async () => {
      const manifestPath = path.join(tempDir, 'env-limit-manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            maxInMemoryFileBytes: 50 * 1024 * 1024,
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });

      vi.stubEnv('MAX_IN_MEMORY_FILE_BYTES', '1048576');
      await expect(provider.getMaxInMemoryFileBytes()).resolves.toBe(1048576);

      vi.stubEnv('MAX_IN_MEMORY_FILE_BYTES', '0');
      await expect(provider.getMaxInMemoryFileBytes()).rejects.toThrow(
        /MAX_IN_MEMORY_FILE_BYTES/i
      );

      vi.stubEnv('MAX_IN_MEMORY_FILE_BYTES', 'not-a-number');
      await expect(provider.getMaxInMemoryFileBytes()).rejects.toThrow(
        /MAX_IN_MEMORY_FILE_BYTES/i
      );
    });

    it('fails fast when manifest configuration.maxInMemoryFileBytes is non-positive or non-integer', async () => {
      const zeroManifestPath = path.join(tempDir, 'zero-limit-manifest.json');
      await fs.writeFile(
        zeroManifestPath,
        JSON.stringify({
          documentTypes: [],
          configuration: {
            maxInMemoryFileBytes: 0,
          },
        }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath: zeroManifestPath });
      await expect(provider.getMaxInMemoryFileBytes()).rejects.toThrow(/invalid manifest/i);
    });

    it('createMaxInMemoryFileBytesProvider resolves direct override, nested configProvider, env, default, and validates positive finite numbers', async () => {
      const fromDirectAndConfig = createMaxInMemoryFileBytesProvider({
        getMaxInMemoryFileBytes: async () => 1024,
        configProvider: {
          getMaxInMemoryFileBytes: async () => 2048,
        },
      });
      await expect(fromDirectAndConfig()).resolves.toBe(1024);

      const fallbackToConfig = createMaxInMemoryFileBytesProvider({
        getMaxInMemoryFileBytes: () => undefined,
        configProvider: {
          getMaxInMemoryFileBytes: async () => 2048,
        },
      });
      await expect(fallbackToConfig()).resolves.toBe(2048);

      vi.stubEnv('MAX_IN_MEMORY_FILE_BYTES', '4096');
      const fallbackToEnv = createMaxInMemoryFileBytesProvider({
        configProvider: {
          getMaxInMemoryFileBytes: async () => undefined,
        },
      });
      await expect(fallbackToEnv()).resolves.toBe(4096);

      vi.unstubAllEnvs();
      const fallbackToDefault = createMaxInMemoryFileBytesProvider();
      await expect(fallbackToDefault()).resolves.toBe(DEFAULT_MAX_IN_MEMORY_FILE_BYTES);

      for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const invalidProvider = createMaxInMemoryFileBytesProvider({
          getMaxInMemoryFileBytes: () => invalid,
        });
        await expect(invalidProvider()).rejects.toThrow(
          /Invalid maxInMemoryFileBytes configuration.*must be a positive finite number/
        );
      }
    });
  });

  describe('Memoization and immutability', () => {
    it('memoizes readParsedSchema by resolved path so repeated or equivalent reads do not hit disk again', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(manifestPath, JSON.stringify({ documentTypes: ['./schemas/doc.json'] }), 'utf-8');
      const schemaDir = path.join(tempDir, 'schemas');
      const schemaPath = path.join(schemaDir, 'doc.json');
      await fs.mkdir(schemaDir, { recursive: true });
      await fs.writeFile(schemaPath, JSON.stringify({ key: 'doc', version: 1 }), 'utf-8');

      const provider = new AppManifestProvider({ manifestPath });
      const first = await provider.readParsedSchema('./schemas/doc.json');
      expect(first).toEqual({ key: 'doc', version: 1 });

      // Overwrite on disk to confirm memoization across equivalent relative paths
      await fs.writeFile(schemaPath, JSON.stringify({ key: 'doc', version: 2 }), 'utf-8');

      const second = await provider.readParsedSchema('schemas/doc.json');
      expect(second).toEqual({ key: 'doc', version: 1 });
    });

    it('deduplicates concurrent readParsedSchema calls and does not cache failures', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(manifestPath, JSON.stringify({ documentTypes: [] }), 'utf-8');
      const schemaDir = path.join(tempDir, 'schemas');
      const schemaPath = path.join(schemaDir, 'concurrent.json');
      await fs.mkdir(schemaDir, { recursive: true });

      const provider = new AppManifestProvider({ manifestPath });
      await expect(provider.readParsedSchema('./schemas/concurrent.json')).rejects.toThrow(
        /failed to read documenttype file/i
      );

      // Creating the file after a failed read should succeed
      await fs.writeFile(schemaPath, JSON.stringify({ key: 'concurrent', nested: { count: 1 } }), 'utf-8');
      const [a, b] = await Promise.all([
        provider.readParsedSchema('./schemas/concurrent.json'),
        provider.readParsedSchema('schemas/concurrent.json'),
      ]);
      expect(a).toEqual({ key: 'concurrent', nested: { count: 1 } });
      expect(b).toEqual({ key: 'concurrent', nested: { count: 1 } });
      expect(a).toBe(b);
      expect(Object.isFrozen(a)).toBe(true);
    });

    it('returns identical deeply frozen references from getRawManifest, readParsedSchema, and configuration getters without per-read cloning', async () => {
      const manifestPath = path.join(tempDir, 'manifest.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          documentTypes: ['./schemas/doc.json'],
          configuration: {
            workspace: { defaultDocumentType: 'comm', timeZone: 'America/New_York' },
            drive: { defaultFolderName: 'Unfiled' },
            sheets: { maxRetries: 3 },
            templates: { archivalNotice: 'ARCHIVAL_TEMPLATE_ID' },
          },
        }),
        'utf-8'
      );
      const schemaDir = path.join(tempDir, 'schemas');
      await fs.mkdir(schemaDir, { recursive: true });
      await fs.writeFile(
        path.join(schemaDir, 'doc.json'),
        JSON.stringify({ key: 'doc', nested: { items: ['a', 'b'] } }),
        'utf-8'
      );

      const provider = new AppManifestProvider({ manifestPath });

      const raw1 = (await provider.getRawManifest()) as {
        documentTypes: string[];
        configuration: { workspace: { defaultDocumentType: string } };
      };
      const raw2 = (await provider.getRawManifest()) as {
        documentTypes: string[];
        configuration: { workspace: { defaultDocumentType: string } };
      };
      expect(raw1).toBe(raw2);
      expect(Object.isFrozen(raw1)).toBe(true);
      expect(Object.isFrozen(raw1.documentTypes)).toBe(true);
      expect(Object.isFrozen(raw1.configuration.workspace)).toBe(true);
      expect(() => {
        raw1.documentTypes.push('mutated');
      }).toThrow(TypeError);
      expect(() => {
        raw1.configuration.workspace.defaultDocumentType = 'mutated';
      }).toThrow(TypeError);

      const schema1 = (await provider.readParsedSchema('./schemas/doc.json')) as {
        nested: { items: string[] };
      };
      const schema2 = (await provider.readParsedSchema('./schemas/doc.json')) as {
        nested: { items: string[] };
      };
      expect(schema1).toBe(schema2);
      expect(Object.isFrozen(schema1)).toBe(true);
      expect(Object.isFrozen(schema1.nested)).toBe(true);
      expect(Object.isFrozen(schema1.nested.items)).toBe(true);
      expect(() => {
        schema1.nested.items.push('mutated');
      }).toThrow(TypeError);

      const ws1 = await provider.getWorkspaceConfig();
      const ws2 = await provider.getWorkspaceConfig();
      expect(ws1).toBe(ws2);
      expect(Object.isFrozen(ws1)).toBe(true);
      expect(() => {
        (ws1 as { defaultDocumentType?: string }).defaultDocumentType = 'mutated';
      }).toThrow(TypeError);

      const drive1 = await provider.getDriveConfig();
      const drive2 = await provider.getDriveConfig();
      expect(drive1).toBe(drive2);
      expect(Object.isFrozen(drive1)).toBe(true);
      expect(() => {
        (drive1 as { defaultFolderName?: string }).defaultFolderName = 'Mutated';
      }).toThrow(TypeError);

      const sheets1 = await provider.getSheetsConfig();
      const sheets2 = await provider.getSheetsConfig();
      expect(sheets1).toBe(sheets2);
      expect(Object.isFrozen(sheets1)).toBe(true);
      expect(() => {
        (sheets1 as { maxRetries?: number }).maxRetries = 99;
      }).toThrow(TypeError);

      const templates1 = await provider.getTemplatesConfig();
      const templates2 = await provider.getTemplatesConfig();
      expect(templates1).toBe(templates2);
      expect(Object.isFrozen(templates1)).toBe(true);
      expect(() => {
        (templates1 as Record<string, string>).archivalNotice = 'MUTATED';
      }).toThrow(TypeError);
    });
  });
});




