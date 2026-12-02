import { describe, it, expect, vi } from 'vitest';
import {
  ParseSchemaRegistryAdapter,
  validateJsonLogicAst,
} from './parse-schema-registry.adapter';
import type { RawManifestProviderPort } from '../ports';
import { HandlebarsAdapter } from '../../../infrastructure/template-engine/handlebars-adapter';

describe('ParseSchemaRegistryAdapter', () => {
  it('treats omitted manifestProvider as a safe no-op', async () => {
    const adapter = new ParseSchemaRegistryAdapter();
    await expect(adapter.initialize()).resolves.toBeUndefined();
    expect(adapter.getParseSchema('any')).toBeUndefined();
    expect(adapter.getTargetSchema('any')).toBeUndefined();
  });

  it('hydrates valid DocumentParseSchema and ParseTargetDocumentSchema', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        name: 'Test Doc',
        documentSchema: {
          fields: [
            { key: 'date', type: 'string' },
            {
              key: 'direction',
              type: 'string',
              options: { source: 'direction', key: 'key', name: 'name' },
            },
            { key: 'description', type: 'string' },
            { key: 'specTag', type: 'string' },
            {
              key: 'specTitle',
              type: 'string',
              linkedField: { sourceField: 'specTag', sourceProperty: 'name' },
            },
          ],
          calculatedFields: [{ key: 'commFolderName', template: '{{date}}' }],
          options: {
            direction: [
              { key: 'IN', name: 'Incoming' },
              { key: 'OT', name: 'Outgoing' },
            ],
          },
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              name: 'Gmail Metadata',
              match: { '==': [{ var: 'email.fromDomain' }, 'inc.nyc'] },
              fields: {
                date: { from: 'email.date' },
                direction: [
                  {
                    when: { in: ['SENT', { var: 'email.labels' }] },
                    set: 'OT',
                  },
                  { set: 'IN' },
                ],
                description: { from: 'email.subjectClean' },
              },
            },
            {
              source: 'drive',
              fields: {
                date: [{ from: 'drive.modifiedTime' }, { from: 'drive.createdTime' }],
              },
            },
          ],
          fallback: {
            strategy: 'ai',
            fields: ['description'],
          },
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await adapter.initialize();

    const parseSchema = adapter.getParseSchema('test-doc');
    expect(parseSchema).toBeDefined();
    expect(parseSchema?.extractors).toHaveLength(2);
    expect(parseSchema?.fallback?.strategy).toBe('ai');

    const targetSchema = adapter.getTargetSchema('test-doc');
    expect(targetSchema).toBeDefined();
    expect(targetSchema?.fields).toHaveLength(5);
    expect(targetSchema?.calculatedFields).toHaveLength(1);
    expect(targetSchema?.options?.direction).toHaveLength(2);
  });

  it('fails fast if documentParseSchema targets an unknown field', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [{ key: 'date', type: 'string' }],
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              fields: {
                unknownField: { from: 'email.subject' },
              },
            },
          ],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'targets unknown field "unknownField"'
    );
  });

  it('fails fast if documentParseSchema targets a CalculatedField directly', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [{ key: 'date', type: 'string' }],
          calculatedFields: [{ key: 'commFolderName' }],
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              fields: {
                commFolderName: { from: 'email.subject' },
              },
            },
          ],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'targets CalculatedField "commFolderName"'
    );
  });

  it('fails fast if documentParseSchema targets a direct LinkedField', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [
            { key: 'specTag', type: 'string' },
            {
              key: 'specTitle',
              type: 'string',
              linkedField: { sourceField: 'specTag', sourceProperty: 'name' },
            },
          ],
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              fields: {
                specTitle: { from: 'email.subject' },
              },
            },
          ],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'targets direct LinkedField "specTitle"'
    );
  });

  it('fails fast if documentParseSchema contains an invalid regex pattern', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [{ key: 'date', type: 'string' }],
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              fields: {
                date: {
                  from: 'email.date',
                  pattern: '[unclosed',
                },
              },
            },
          ],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'invalid RegExp pattern "[unclosed"'
    );
  });

  it('fails fast if documentParseSchema contains an invalid JsonLogic AST', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [{ key: 'date', type: 'string' }],
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              match: { invalidOperatorXYZ: [1, 2] },
              fields: {
                date: { from: 'email.date' },
              },
            },
          ],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'Invalid JsonLogic AST: Unrecognized operation invalidOperatorXYZ'
    );
  });

  it('fails fast if fallback.fields targets an unknown, calculated, or linked field', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [{ key: 'date', type: 'string' }],
        },
        documentParseSchema: {
          extractors: [],
          fallback: {
            strategy: 'ai',
            fields: ['unknownField'],
          },
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'DocumentParseSchema fallback in "./types/test-doc.json" targets unknown field "unknownField"'
    );
  });

  it('fails fast if lookup: true targets a field without options', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        name: 'Test Doc',
        documentSchema: {
          fields: [{ key: 'date', type: 'string' }],
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              fields: {
                date: { from: 'email.date', lookup: true },
              },
            },
          ],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'DocumentParseSchema in "./types/test-doc.json" specifies lookup: true for field "date" which does not have options'
    );
  });

  it('fails fast if lookup rule contains invalid excludePattern', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        name: 'Test Doc',
        documentSchema: {
          fields: [
            {
              key: 'contact',
              type: 'string',
              options: { source: 'contacts', key: 'key', name: 'name' },
            },
          ],
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              fields: {
                contact: { from: 'email.to', excludePattern: '(?+invalid[regex', lookup: true },
              },
            },
          ],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(/contains invalid excludePattern/i);
  });

  it('fails fast if Tier 1 static options tuple contains empty or whitespace-only alias', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        name: 'Test Doc',
        documentSchema: {
          fields: [
            {
              key: 'direction',
              type: 'string',
              options: { source: 'direction', key: 'key', name: 'name' },
            },
          ],
          options: {
            direction: [
              { key: 'IN', name: 'Incoming', aliases: ['  '] },
            ],
          },
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'Empty or whitespace-only alias found in DocumentType "test-doc" options "direction" for key "IN"'
    );
  });

  it('fails fast if Tier 1 static options tuple contains duplicate case-insensitively normalized alias across two keys', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        name: 'Test Doc',
        documentSchema: {
          fields: [
            {
              key: 'direction',
              type: 'string',
              options: { source: 'direction', key: 'key', name: 'name' },
            },
          ],
          options: {
            direction: [
              { key: 'IN', name: 'Incoming', aliases: ['inbound', 'direct'] },
              { key: 'OT', name: 'Outgoing', aliases: ['outbound', 'INBOUND'] },
            ],
          },
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'Duplicate alias "INBOUND" (normalized "inbound") in DocumentType "test-doc" options "direction" between keys "IN" and "OT"'
    );
  });

  it('fails fast if Tier 3 shared AliasDictionary source does not match manifest sourceKey', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: [],
        aliases: {
          contacts: './aliases/contacts.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'mismatched-source',
        mappings: {
          c1: ['alias1'],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'AliasDictionary file "./aliases/contacts.json" specifies source "mismatched-source" but manifest expects "contacts"'
    );
  });

  it('fails fast if Tier 3 shared AliasDictionary contains empty or whitespace alias', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: [],
        aliases: {
          contacts: './aliases/contacts.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'contacts',
        mappings: {
          c1: ['   '],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'Empty or whitespace-only alias in AliasDictionary "./aliases/contacts.json" for key "c1"'
    );
  });

  it('fails fast if Tier 3 shared AliasDictionary contains duplicate case-insensitively normalized alias across two keys', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: [],
        aliases: {
          contacts: './aliases/contacts.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'contacts',
        mappings: {
          c1: ['@acme.com', 'Acme Corp'],
          c2: ['@ACME.COM', 'Beta Corp'],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'Duplicate alias "@ACME.COM" (normalized "@acme.com") in AliasDictionary "./aliases/contacts.json" between keys "c1" and "c2"'
    );
  });

  it('hydrates Tier 1 static options aliases and Tier 3 shared AliasDictionary successfully', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
        aliases: {
          contacts: './aliases/contacts.json',
        },
      }),
      readParsedSchema: vi.fn().mockImplementation(async (relPath: string) => {
        if (relPath === './types/test-doc.json') {
          return {
            key: 'test-doc',
            name: 'Test Doc',
            documentSchema: {
              fields: [
                {
                  key: 'direction',
                  type: 'string',
                  options: { source: 'direction', key: 'key', name: 'name' },
                },
                {
                  key: 'contact',
                  type: 'string',
                  options: {
                    source: 'contacts',
                    key: 'key',
                    name: 'name',
                  },
                },
              ],
              optionSources: {
                contacts: { provider: 'google_drive', relativePath: 'Contacts' },
              },
              options: {
                direction: [
                  { key: 'IN', name: 'Incoming', aliases: ['inbound'] },
                  { key: 'OT', name: 'Outgoing', aliases: ['outbound'] },
                ],
              },
            },
            documentParseSchema: {
              extractors: [
                {
                  source: 'gmail',
                  fields: {
                    contact: { from: 'email.to', excludePattern: '@inc\\.nyc', lookup: true },
                  },
                },
              ],
            },
          };
        }
        if (relPath === './aliases/contacts.json') {
          return {
            source: 'contacts',
            mappings: {
              pavarini: ['@pavarini.com', 'PCNE'],
              structureTone: ['@structuretone.com', 'STO'],
            },
          };
        }
        return undefined;
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await adapter.initialize();

    const targetSchema = adapter.getTargetSchema('test-doc');
    expect(targetSchema?.options?.direction[0].aliases).toEqual(['inbound']);
    expect(targetSchema?.optionSources?.contacts).toEqual({
      provider: 'google_drive',
      relativePath: 'Contacts',
    });

    const contactAliases = adapter.getAliasDictionary('contacts');
    expect(contactAliases).toBeDefined();
    expect(contactAliases?.source).toBe('contacts');
    expect(contactAliases?.mappings.pavarini).toEqual(['@pavarini.com', 'PCNE']);
    expect(contactAliases?.mappings.structuretone).toEqual(['@structuretone.com', 'STO']);
  });

  it('normalizes AliasDictionary mapping keys trimmed and case-insensitively and fails fast on blank or colliding normalized keys (Ticket #360)', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: [],
        aliases: {
          vendors: './aliases/vendors.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'vendors',
        mappings: {
          ' Carn ': ['@carnegiefabrics.com', 'Carnegie'],
          Delta: ['@deltafabrics.com'],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await adapter.initialize();

    expect(adapter.getAliasDictionary('vendors')).toEqual({
      source: 'vendors',
      mappings: {
        carn: ['@carnegiefabrics.com', 'Carnegie'],
        delta: ['@deltafabrics.com'],
      },
    });

    const collidingProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: [],
        aliases: {
          vendors: './aliases/vendors.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'vendors',
        mappings: {
          Carn: ['@carnegiefabrics.com'],
          ' carn ': ['Carnegie'],
        },
      }),
    };

    const collidingAdapter = new ParseSchemaRegistryAdapter(collidingProvider);
    await expect(collidingAdapter.initialize()).rejects.toThrow(
      'Duplicate normalized key "carn" in AliasDictionary "./aliases/vendors.json"'
    );

    const blankKeyProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: [],
        aliases: {
          vendors: './aliases/vendors.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'vendors',
        mappings: {
          '   ': ['SomeAlias'],
        },
      }),
    };

    const blankKeyAdapter = new ParseSchemaRegistryAdapter(blankKeyProvider);
    await expect(blankKeyAdapter.initialize()).rejects.toThrow(
      'Empty or whitespace-only key in AliasDictionary "./aliases/vendors.json"'
    );
  });

  it('fails fast if extractor.fields contains an empty rule array []', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [{ key: 'date', type: 'string' }],
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'gmail',
              fields: {
                date: [],
              },
            },
          ],
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      /Invalid DocumentParseSchema structure/
    );
  });

  it('resolves configured options.key for Tier 1 duplicate-alias validation when options.key !== "key"', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [
            {
              key: 'specTag',
              type: 'string',
              options: { source: 'specItems', key: 'code', name: 'title' },
            },
          ],
          options: {
            specItems: [
              { code: '071200', title: 'Waterproofing', aliases: ['wp'] },
              { code: '092200', title: 'Drywall', aliases: ['WP'] },
            ],
          },
        },
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'Duplicate alias "WP" (normalized "wp") in DocumentType "test-doc" options "specItems" between keys "071200" and "092200"'
    );
  });

  it('preserves custom error message for non-array tuple.aliases and strips extra field properties via TypeBox cleaning', async () => {
    const nonArrayProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [{ key: 'contact', type: 'string', options: { source: 'contacts', key: 'key' } }],
          options: {
            contacts: [{ key: 'PMG', name: 'Pavarini', aliases: 'not-an-array' }],
          },
        },
      }),
    };
    const badAdapter = new ParseSchemaRegistryAdapter(nonArrayProvider);
    await expect(badAdapter.initialize()).rejects.toThrow(
      'Invalid aliases in option tuple for key "PMG" in DocumentType "test-doc": must be an array'
    );

    const extraPropsProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/test-doc.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'test-doc',
        documentSchema: {
          fields: [
            {
              key: 'date',
              name: 'Date',
              type: 'string',
              description: 'Should be stripped',
              required: true,
              minLength: 6,
              pattern: '^\\d{6}$',
            },
          ],
          calculatedFields: [
            { key: 'calc', name: 'Calc', template: '{{date}}' },
          ],
        },
      }),
    };
    const cleanAdapter = new ParseSchemaRegistryAdapter(extraPropsProvider);
    await cleanAdapter.initialize();
    const targetSchema = cleanAdapter.getTargetSchema('test-doc');
    expect(targetSchema?.fields[0]).toEqual({
      key: 'date',
      name: 'Date',
      type: 'string',
      minLength: 6,
      pattern: '^\\d{6}$',
    });
    expect(targetSchema?.calculatedFields?.[0]).toEqual({
      key: 'calc',
      name: 'Calc',
    });
  });

  it('fails fast if AliasDictionary contains unknown properties (strict validation without Value.Clean)', async () => {
    const mockManifestProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: [],
        aliases: {
          contacts: './aliases/contacts.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'contacts',
        mappings: {
          c1: ['@acme.com'],
        },
        extraKey: true,
      }),
    };

    const adapter = new ParseSchemaRegistryAdapter(mockManifestProvider);
    await expect(adapter.initialize()).rejects.toThrow(
      'Invalid AliasDictionary in "./aliases/contacts.json"'
    );
  });

  it('hydrates and validates AliasDictionary even when documentTypes is omitted or non-array', async () => {
    const validProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        aliases: {
          contacts: './aliases/contacts.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'contacts',
        mappings: {
          c1: ['@acme.com', 'ACME'],
        },
      }),
    };

    const validAdapter = new ParseSchemaRegistryAdapter(validProvider);
    await validAdapter.initialize();
    expect(validAdapter.getAliasDictionary('contacts')).toEqual({
      source: 'contacts',
      mappings: {
        c1: ['@acme.com', 'ACME'],
      },
    });

    const invalidProvider: RawManifestProviderPort = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: null,
        aliases: {
          contacts: './aliases/contacts.json',
        },
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        source: 'wrong-source',
        mappings: {
          c1: ['@acme.com'],
        },
      }),
    };

    const invalidAdapter = new ParseSchemaRegistryAdapter(invalidProvider);
    await expect(invalidAdapter.initialize()).rejects.toThrow(
      'AliasDictionary file "./aliases/contacts.json" specifies source "wrong-source" but manifest expects "contacts"'
    );
  });

  describe('validateJsonLogicAst', () => {
    it('accepts valid JsonLogic operations', () => {
      expect(() =>
        validateJsonLogicAst({ '==': [{ var: 'email.fromDomain' }, 'inc.nyc'] })
      ).not.toThrow();
      expect(() =>
        validateJsonLogicAst({
          or: [
            { in: ['SENT', { var: 'email.labels' }] },
            { '==': [{ var: 'email.fromDomain' }, 'inc.nyc'] },
          ],
        })
      ).not.toThrow();
      expect(() => validateJsonLogicAst(true)).not.toThrow();
      expect(() => validateJsonLogicAst(null)).not.toThrow();
    });

    it('rejects objects with multiple operation keys', () => {
      expect(() =>
        validateJsonLogicAst({ '==': [1, 1], '!=': [2, 2] })
      ).toThrow('operation object must have exactly 1 key');
    });

    it('rejects empty operation objects', () => {
      expect(() => validateJsonLogicAst({})).toThrow(
        'operation object must have exactly 1 key'
      );
    });

    it('rejects unrecognized operators', () => {
      expect(() =>
        validateJsonLogicAst({ unknownOp: ['foo'] })
      ).toThrow('Unrecognized operation unknownOp');
    });
  });

  describe('DriveExtractorRule fail-fast validation (#307)', () => {
    it('rejects unknown from source in source: "drive" extractor', async () => {
      const adapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-doc',
          documentSchema: { fields: [{ key: 'date', type: 'string' }] },
          documentParseSchema: {
            extractors: [
              {
                source: 'drive',
                fields: { date: { from: 'drive.unknownField' } },
              },
            ],
          },
        }),
      });
      await expect(adapter.initialize()).rejects.toThrow(/Invalid DocumentParseSchema structure/i);
    });

    it('rejects invalid regex, lookup on non-LookupField, and CalculatedField/LinkedField targets in source: "drive"', async () => {
      const badRegexAdapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-doc',
          documentSchema: { fields: [{ key: 'date', type: 'string' }] },
          documentParseSchema: {
            extractors: [
              {
                source: 'drive',
                fields: { date: { from: 'drive.fileNameStem', pattern: '(?+bad' } },
              },
            ],
          },
        }),
      });
      await expect(badRegexAdapter.initialize()).rejects.toThrow(/invalid RegExp pattern/i);

      const badLookupAdapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-doc',
          documentSchema: { fields: [{ key: 'date', type: 'string' }] },
          documentParseSchema: {
            extractors: [
              {
                source: 'drive',
                fields: { date: { from: 'drive.fileNameStem', lookup: true } },
              },
            ],
          },
        }),
      });
      await expect(badLookupAdapter.initialize()).rejects.toThrow(/does not have options/i);

      const badCalcAdapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-doc',
          documentSchema: {
            fields: [
              { key: 'specTag', type: 'string' },
              { key: 'specTitle', type: 'string', linkedField: { sourceField: 'specTag', sourceProperty: 'name' } },
            ],
            calculatedFields: [{ key: 'fileName', template: '{{specTag}}' }],
          },
          documentParseSchema: {
            extractors: [
              {
                source: 'drive',
                fields: { fileName: { from: 'drive.fileNameStem' } },
              },
            ],
          },
        }),
      });
      await expect(badCalcAdapter.initialize()).rejects.toThrow(/CalculatedField/i);

      const badLinkedAdapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-doc',
          documentSchema: {
            fields: [
              { key: 'specTag', type: 'string' },
              { key: 'specTitle', type: 'string', linkedField: { sourceField: 'specTag', sourceProperty: 'name' } },
            ],
          },
          documentParseSchema: {
            extractors: [
              {
                source: 'drive',
                fields: { specTitle: { from: 'drive.fileNameStem' } },
              },
            ],
          },
        }),
      });
      await expect(badLinkedAdapter.initialize()).rejects.toThrow(/LinkedField/i);
    });
  });

  describe('Ticket #308: FieldCandidateNormalizeSchema validation at ParseSchemaRegistryPort.initialize()', () => {
    it('accepts normalize: "yymmdd" on both gmail and drive extract and lookup rules and rejects unknown normalize modes or set rules with normalize', async () => {
      const validAdapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-doc',
          documentSchema: {
            fields: [
              { key: 'date', type: 'string' },
              {
                key: 'contact',
                type: 'string',
                options: { source: 'contacts', key: 'key', name: 'name' },
              },
            ],
            options: {
              contacts: [{ key: 'ACM', name: 'Acme' }],
            },
          },
          documentParseSchema: {
            extractors: [
              {
                source: 'gmail',
                fields: {
                  date: { from: 'email.subjectClean', normalize: 'yymmdd' },
                  contact: { from: 'email.subjectClean', normalize: 'yymmdd', lookup: true },
                },
              },
              {
                source: 'drive',
                fields: {
                  date: [
                    { from: 'drive.fileNameStem', normalize: 'yymmdd' },
                    { from: 'drive.modifiedTime' },
                  ],
                  contact: { from: 'drive.fileNameStem', normalize: 'yymmdd', lookup: true },
                },
              },
            ],
          },
        }),
      });
      await expect(validAdapter.initialize()).resolves.toBeUndefined();

      for (const badRule of [
        { source: 'drive', fields: { date: { from: 'drive.fileNameStem', normalize: 'invalidMode' } } },
        { source: 'gmail', fields: { date: { from: 'email.subjectClean', normalize: 'invalidMode' } } },
        { source: 'drive', fields: { contact: { from: 'drive.fileNameStem', normalize: 'invalidMode', lookup: true } } },
        { source: 'drive', fields: { date: { set: '261115', normalize: 'yymmdd' } } },
      ]) {
        const badAdapter = new ParseSchemaRegistryAdapter({
          getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
          readParsedSchema: vi.fn().mockResolvedValue({
            key: 'test-doc',
            documentSchema: {
              fields: [
                { key: 'date', type: 'string' },
                {
                  key: 'contact',
                  type: 'string',
                  options: { source: 'contacts', key: 'key', name: 'name' },
                },
              ],
            },
            documentParseSchema: {
              extractors: [badRule],
            },
          }),
        });
        await expect(badAdapter.initialize()).rejects.toThrow(/Invalid DocumentParseSchema structure/i);
      }
    });
  });

  describe('Ticket #310: Submittal normalizer modes (digits6, pad3, revision, cleanFilenameText) at ParseSchemaRegistryPort.initialize()', () => {
    it('accepts digits6, pad3, revision, and cleanFilenameText on gmail and drive rules and rejects unknown modes', async () => {
      const validAdapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-doc',
          documentSchema: {
            fields: [
              { key: 'section', type: 'string' },
              { key: 'number', type: 'string' },
              { key: 'revision', type: 'string' },
              { key: 'title', type: 'string' },
            ],
          },
          documentParseSchema: {
            extractors: [
              {
                source: 'gmail',
                fields: {
                  section: { from: 'attachmentName', pattern: '(\\d{2} \\d{2} \\d{2})', group: 1, normalize: 'digits6' },
                  number: { from: 'attachmentName', pattern: '(\\d{1,3})', group: 1, normalize: 'pad3' },
                  revision: { from: 'attachmentName', pattern: '(v\\d+)', group: 1, normalize: 'revision' },
                  title: { from: 'attachmentName', pattern: '(.+)', group: 1, normalize: 'cleanFilenameText' },
                },
              },
              {
                source: 'drive',
                fields: {
                  section: { from: 'drive.fileNameStem', pattern: '(\\d{2} \\d{2} \\d{2})', group: 1, normalize: 'digits6' },
                  number: { from: 'drive.fileNameStem', pattern: '(\\d{1,3})', group: 1, normalize: 'pad3' },
                  revision: { from: 'drive.fileNameStem', pattern: '(v\\d+)', group: 1, normalize: 'revision' },
                  title: { from: 'drive.fileNameStem', pattern: '(.+)', group: 1, normalize: 'cleanFilenameText' },
                },
              },
            ],
          },
        }),
      });
      await expect(validAdapter.initialize()).resolves.toBeUndefined();

      const badAdapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-doc',
          documentSchema: {
            fields: [{ key: 'section', type: 'string' }],
          },
          documentParseSchema: {
            extractors: [
              {
                source: 'drive',
                fields: {
                  section: { from: 'drive.fileNameStem', normalize: 'unknownNormalizer' },
                },
              },
            ],
          },
        }),
      });
      await expect(badAdapter.initialize()).rejects.toThrow(/Invalid DocumentParseSchema structure/i);
    });
  });

  describe('Ticket #311: compactAlnum normalizer mode at ParseSchemaRegistryPort.initialize()', () => {
    it('accepts compactAlnum on gmail and drive lookup/extract rules', async () => {
      const validAdapter = new ParseSchemaRegistryAdapter({
        getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-ffe.json'] }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'test-ffe',
          documentSchema: {
            fields: [
              { key: 'specTag', type: 'string', options: { source: 'specs', key: 'key' } },
            ],
            options: {
              specs: [{ key: 'CG104', name: 'BED - KING' }],
            },
          },
          documentParseSchema: {
            extractors: [
              {
                source: 'gmail',
                fields: {
                  specTag: {
                    from: 'attachmentName',
                    pattern: '([A-Za-z]{2}[\\s._-]?\\d{3}[A-Za-z]?)',
                    group: 1,
                    normalize: 'compactAlnum',
                    lookup: true,
                  },
                },
              },
              {
                source: 'drive',
                fields: {
                  specTag: {
                    from: 'drive.fileNameStem',
                    pattern: '([A-Za-z]{2}[\\s._-]?\\d{3}[A-Za-z]?)',
                    group: 1,
                    normalize: 'compactAlnum',
                    lookup: true,
                  },
                },
              },
            ],
          },
        }),
      });
      await expect(validAdapter.initialize()).resolves.toBeUndefined();
    });
  });

  describe('Ticket #315: DocumentFormSchema hydration and fail-fast validation', () => {
    const formTemplateParser = new HandlebarsAdapter();

    const baseDocSchema = {
      fields: [
        { key: 'section', type: 'string', pattern: '^\\d{6}$' },
        { key: 'number', type: 'string', pattern: '^\\d{3}$' },
        { key: 'revision', type: 'string' },
        { key: 'title', type: 'string' },
        { key: 'date', type: 'string' },
        {
          key: 'action',
          type: 'string',
          options: { source: 'actions', key: 'key', name: 'name' },
        },
        {
          key: 'specTag',
          type: 'string',
          options: { source: 'specs', key: 'key', name: 'name' },
        },
        {
          key: 'specTitle',
          type: 'string',
          linkedField: { sourceField: 'specTag', sourceProperty: 'name' },
        },
        {
          key: 'vendor',
          type: 'string',
          options: {
            source: 'vendors',
            key: 'key',
            name: 'name',
          },
        },
      ],
      optionSources: {
        vendors: { provider: 'google_drive', properties: ['key', 'name', 'companyName'] },
      },
      options: {
        actions: [
          { key: 'REC', name: 'Received', suffix: '' },
          { key: 'RR', name: 'Revise & Resubmit', suffix: '_RR' },
          { key: 'NOC', name: 'No Objections As Corrected', suffix: '_NOC' },
          { key: 'NET', name: 'No Exceptions Taken', suffix: '_NET' },
        ],
        specs: [{ key: 'CG104', name: 'BED - KING' }],
      },
      calculatedFields: [{ key: 'fileName', name: 'File Name', template: '{{section}}' }],
    };

    function makeAdapter(docDef: Record<string, unknown>, includeParser = true) {
      return new ParseSchemaRegistryAdapter(
        {
          getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
          readParsedSchema: vi.fn().mockResolvedValue({
            key: 'test-doc',
            documentSchema: baseDocSchema,
            ...docDef,
          }),
        },
        includeParser ? formTemplateParser : undefined
      );
    }

    it('hydrates standalone documentFormSchema even when documentParseSchema is omitted', async () => {
      const adapter = makeAdapter({
        documentFormSchema: {
          fields: {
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
      });

      await adapter.initialize();

      expect(adapter.getParseSchema('test-doc')).toBeUndefined();
      expect(adapter.getDocumentFormSchema('test-doc')).toEqual({
        fields: {
          'Submittal Response': {
            template: '{{action.name}}',
            valueMap: { RR: 'Revise and Resubmit' },
          },
          Date: {
            template: '{{date}}',
            format: 'date',
          },
        },
      });
    });

    it('validates { source: "form" } extractors with optional name and JsonLogic match when documentFormSchema exists', async () => {
      const adapter = makeAdapter({
        documentFormSchema: {
          fields: {
            'Submittal Response': {
              template: '{{action.suffix}}',
            },
            Date: {
              template: '{{date}}',
              format: 'date',
            },
          },
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'form',
              name: 'PDF Cover Stamp',
              match: { '==': [{ var: 'drive.isFolder' }, false] },
            },
          ],
        },
      });

      await expect(adapter.initialize()).resolves.toBeUndefined();
      expect(adapter.getParseSchema('test-doc')?.extractors).toEqual([
        {
          source: 'form',
          name: 'PDF Cover Stamp',
          match: { '==': [{ var: 'drive.isFolder' }, false] },
        },
      ]);
    });

    it('fails fast if documentFormSchema is present without FormTemplateParserPort', async () => {
      const adapter = makeAdapter(
        {
          documentFormSchema: {
            fields: {
              Date: { template: '{{date}}' },
            },
          },
        },
        false
      );

      await expect(adapter.initialize()).rejects.toThrow(/FormTemplateParserPort/i);
    });

    it.each([
      ['empty fields', { fields: {} }],
      ['empty valueMap', { fields: { 'Submittal Response': { template: '{{action.name}}', valueMap: {} } } }],
      ['unknown fieldKey', { fields: { Foo: { template: '{{unknownField}}' } } }],
      ['CalculatedField target', { fields: { Foo: { template: '{{fileName}}' } } }],
      ['CalculatedField namespace', { fields: { Foo: { template: '{{calculated.fileName}}' } } }],
      ['Stage-2 Document namespace', { fields: { Foo: { template: '{{Document.data.section}}' } } }],
      ['path deeper than fieldKey.property', { fields: { Foo: { template: '{{a.b.c}}' } } }],
      ['this/section relative path', { fields: { Foo: { template: '{{this/section}}' } } }],
      ['this/a/b nested relative path', { fields: { Foo: { template: '{{this/a/b}}' } } }],
      ['.. relative path', { fields: { Foo: { template: '{{..}}' } } }],
      ['direct LinkedField target', { fields: { Foo: { template: '{{specTitle}}' } } }],
      ['zero-token template', { fields: { Foo: { template: 'literal' } } }],
      ['logic block in template', { fields: { Foo: { template: '{{#if date}}{{date}}{{/if}}' } } }],
      ['duplicate fieldKey in multi-token template', { fields: { Foo: { template: '{{section}}-{{section}}' } } }],
      ['.property on non-LookupField', { fields: { Foo: { template: '{{section.key}}' } } }],
      ['invalid .property on static LookupField', { fields: { Foo: { template: '{{action.nonExistent}}' } } }],
      ['format: date on multi-token template', { fields: { Foo: { template: '{{section}}-{{number}}', format: 'date' } } }],
      ['valueMap on multi-token template', { fields: { Foo: { template: '{{specTag.key}}-{{revision}}', valueMap: { CG104: 'Chair' } } } }],
      ['unsupported multi-token field type (title)', { fields: { Foo: { template: '{{section}}-{{title}}' } } }],
      ['unsupported multi-token field type (date)', { fields: { Foo: { template: '{{section}}-{{date}}' } } }],
      ['valueMap on non-LookupField', { fields: { Foo: { template: '{{title}}', valueMap: { A: 'Alpha' } } } }],
      ['whitespace-only valueMap key', { fields: { Foo: { template: '{{action.name}}', valueMap: { '   ': 'Alpha' } } } }],
      ['whitespace-only valueMap value', { fields: { Foo: { template: '{{action.name}}', valueMap: { RR: '   ' } } } }],
      ['unknown valueMap key vs static options', { fields: { Foo: { template: '{{action.name}}', valueMap: { BOGUS: 'Bogus Label' } } } }],
      [
        'case-insensitive duplicate valueMap labels across keys',
        {
          fields: {
            Foo: {
              template: '{{action.name}}',
              valueMap: { RR: 'Custom Label', NET: ' custom label ' },
            },
          },
        },
      ],
      [
        'valueMap label colliding with canonical key of another tuple',
        {
          fields: {
            Foo: {
              template: '{{action.name}}',
              valueMap: { RR: 'net' },
            },
          },
        },
      ],
      [
        'valueMap label colliding with canonical name of another tuple',
        {
          fields: {
            Foo: {
              template: '{{action.name}}',
              valueMap: { RR: 'no exceptions taken' },
            },
          },
        },
      ],
    ])('rejects invalid documentFormSchema (%s)', async (_label, documentFormSchema) => {
      const adapter = makeAdapter({ documentFormSchema });
      await expect(adapter.initialize()).rejects.toThrow();
    });

    it('allows dynamic LookupField .property and valid valueMap without static tuple restriction', async () => {
      const adapter = makeAdapter({
        documentFormSchema: {
          fields: {
            Vendor: {
              template: '{{vendor.companyName}}',
              valueMap: { V1: 'Vendor One' },
            },
            'Submittal No': {
              template: '{{section}}-{{number}}-{{revision}}',
            },
            'FF&E No': {
              template: '{{specTag.key}}-{{revision}}',
            },
          },
        },
      });
      await expect(adapter.initialize()).resolves.toBeUndefined();
    });

    it('rejects { source: "form" } when documentFormSchema is absent', async () => {
      const adapter = makeAdapter({
        documentParseSchema: {
          extractors: [{ source: 'form' }],
        },
      });
      await expect(adapter.initialize()).rejects.toThrow(/documentFormSchema/i);
    });

    it('rejects invalid JsonLogic AST on { source: "form" } extractor.match', async () => {
      const adapter = makeAdapter({
        documentFormSchema: {
          fields: { Date: { template: '{{date}}' } },
        },
        documentParseSchema: {
          extractors: [
            {
              source: 'form',
              match: { unknownOp: [1, 2] },
            },
          ],
        },
      });
      await expect(adapter.initialize()).rejects.toThrow(/Invalid JsonLogic AST/i);
    });

    it('accepts number.pattern "^\\\\d{3,}$" and rejects fixed 4-digit "^\\\\d{4}$" in multi-token templates (#317)', async () => {
      const validAdapter = new ParseSchemaRegistryAdapter(
        {
          getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
          readParsedSchema: vi.fn().mockResolvedValue({
            key: 'test-doc',
            documentSchema: {
              ...baseDocSchema,
              fields: baseDocSchema.fields.map((f) =>
                f.key === 'number' ? { ...f, pattern: '^\\d{3,}$' } : f
              ),
            },
            documentFormSchema: {
              fields: {
                'Submittal No': { template: '{{section}}-{{number}}-{{revision}}' },
              },
            },
          }),
        },
        formTemplateParser
      );
      await expect(validAdapter.initialize()).resolves.toBeUndefined();

      const invalidAdapter = new ParseSchemaRegistryAdapter(
        {
          getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
          readParsedSchema: vi.fn().mockResolvedValue({
            key: 'test-doc',
            documentSchema: {
              ...baseDocSchema,
              fields: baseDocSchema.fields.map((f) =>
                f.key === 'number' ? { ...f, pattern: '^\\d{4}$' } : f
              ),
            },
            documentFormSchema: {
              fields: {
                'Submittal No': { template: '{{section}}-{{number}}-{{revision}}' },
              },
            },
          }),
        },
        formTemplateParser
      );
      await expect(invalidAdapter.initialize()).rejects.toThrow(/unsupported field "number"/i);
    });

    it('hydrates optionSources on ParseTargetDocumentSchema and validates DocumentFormSchema template properties against OptionSource.properties', async () => {
      const makeOptionSourcesAdapter = (formFields: Record<string, unknown>, optionSourcesOverride?: unknown) =>
        new ParseSchemaRegistryAdapter(
          {
            getRawManifest: vi.fn().mockResolvedValue({ documentTypes: ['./types/test-doc.json'] }),
            readParsedSchema: vi.fn().mockResolvedValue({
              key: 'test-doc',
              documentSchema: {
                fields: [
                  {
                    key: 'action',
                    type: 'string',
                    options: { source: 'actions', key: 'key', name: 'name', allowUserInput: false },
                  },
                  {
                    key: 'contact',
                    type: 'string',
                    options: { source: 'contactFolders', key: 'key', name: 'name', allowUserInput: true },
                  },
                ],
                optionSources: optionSourcesOverride ?? {
                  actions: { provider: 'document_log', properties: ['key', 'name', 'suffix'] },
                  contactFolders: { provider: 'google_drive', method: 'list_folders', relativePath: 'Contacts' },
                },
              },
              documentFormSchema: {
                fields: formFields,
              },
            }),
          },
          formTemplateParser
        );

      const validAdapter = makeOptionSourcesAdapter({
        Response: {
          template: '{{action.name}}',
          valueMap: { RR: 'Revise and Resubmit' },
        },
        ContactName: {
          template: '{{contact.name}}',
        },
      });
      await expect(validAdapter.initialize()).resolves.toBeUndefined();
      expect(validAdapter.getTargetSchema('test-doc')).toMatchObject({
        optionSources: {
          actions: { provider: 'document_log', properties: ['key', 'name', 'suffix'] },
          contactFolders: { provider: 'google_drive', method: 'list_folders', relativePath: 'Contacts' },
        },
      });

      const badPropAdapter = makeOptionSourcesAdapter({
        Response: { template: '{{action.undeclaredProp}}' },
      });
      await expect(badPropAdapter.initialize()).rejects.toThrow(
        /accesses unknown property "\.undeclaredProp"/i
      );

      const badDrivePropAdapter = makeOptionSourcesAdapter({
        ContactName: { template: '{{contact.undeclaredProp}}' },
      });
      await expect(badDrivePropAdapter.initialize()).rejects.toThrow(
        /accesses unknown property "\.undeclaredProp"/i
      );

      const invalidSourceAdapter = makeOptionSourcesAdapter(
        { Response: { template: '{{action.name}}' } },
        { actions: { provider: 'document_log', properties: [] } }
      );
      await expect(invalidSourceAdapter.initialize()).rejects.toThrow(/optionSources/i);
    });
  });

  describe('Concurrency safety, rejection recovery, atomic staging, and frozen references (#460)', () => {
    const formTemplateParser = new HandlebarsAdapter();

    function createValidDocType(key: string) {
      return {
        key,
        documentSchema: {
          fields: [{ key: 'title', type: 'string' }],
        },
        documentFormSchema: {
          fields: {
            Title: { template: '{{title}}' },
          },
        },
        documentParseSchema: {
          extractors: [{ source: 'form' }],
        },
      };
    }

    it('deduplicates concurrent initialize() calls via initPromise', async () => {
      let resolveManifest!: (value: unknown) => void;
      const getRawManifest = vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveManifest = resolve;
          })
      );
      const readParsedSchema = vi.fn().mockResolvedValue(createValidDocType('test-doc'));

      const adapter = new ParseSchemaRegistryAdapter(
        { getRawManifest, readParsedSchema },
        formTemplateParser
      );

      const p1 = adapter.initialize();
      const p2 = adapter.initialize();
      expect(getRawManifest).toHaveBeenCalledTimes(1);

      resolveManifest({
        documentTypes: ['./types/test-doc.json'],
      });

      await Promise.all([p1, p2]);
      expect(getRawManifest).toHaveBeenCalledTimes(1);
      expect(readParsedSchema).toHaveBeenCalledTimes(1);
      expect(adapter.getParseSchema('test-doc')).toBeDefined();
    });

    it('clears initPromise on rejection so a subsequent initialize() call can recover', async () => {
      const getRawManifest = vi
        .fn()
        .mockRejectedValueOnce(new Error('Transient manifest failure'))
        .mockResolvedValueOnce({
          documentTypes: ['./types/test-doc.json'],
        });
      const readParsedSchema = vi.fn().mockResolvedValue(createValidDocType('test-doc'));

      const adapter = new ParseSchemaRegistryAdapter(
        { getRawManifest, readParsedSchema },
        formTemplateParser
      );

      await expect(adapter.initialize()).rejects.toThrow('Transient manifest failure');
      expect(adapter.getParseSchema('test-doc')).toBeUndefined();

      await expect(adapter.initialize()).resolves.toBeUndefined();
      expect(getRawManifest).toHaveBeenCalledTimes(2);
      expect(adapter.getParseSchema('test-doc')).toBeDefined();
    });

    it('stages parsed maps locally so a mid-initialization failure leaves no partial state', async () => {
      const readParsedSchema = vi
        .fn()
        .mockResolvedValueOnce(createValidDocType('valid-first'))
        .mockResolvedValueOnce({
          key: 'invalid-second',
          documentSchema: {
            fields: [{ key: 'title', type: 'string' }],
          },
          documentParseSchema: {
            extractors: [{ source: 'form' }], // missing documentFormSchema -> throws
          },
        });

      const adapter = new ParseSchemaRegistryAdapter(
        {
          getRawManifest: vi.fn().mockResolvedValue({
            documentTypes: ['./types/valid-first.json', './types/invalid-second.json'],
          }),
          readParsedSchema,
        },
        formTemplateParser
      );

      await expect(adapter.initialize()).rejects.toThrow(/without a documentFormSchema/i);
      expect(adapter.getTargetSchema('valid-first')).toBeUndefined();
      expect(adapter.getDocumentFormSchema('valid-first')).toBeUndefined();
      expect(adapter.getParseSchema('valid-first')).toBeUndefined();
    });

    it('returns recursively frozen outputs with stable reference identity', async () => {
      const readParsedSchema = vi.fn().mockImplementation(async (relPath: string) => {
        if (relPath === './aliases/contacts.json') {
          return {
            source: 'contacts',
            mappings: {
              'c-1': ['Acme Corp', 'Acme'],
            },
          };
        }
        return createValidDocType('test-doc');
      });

      const adapter = new ParseSchemaRegistryAdapter(
        {
          getRawManifest: vi.fn().mockResolvedValue({
            documentTypes: ['./types/test-doc.json'],
            aliases: {
              contacts: './aliases/contacts.json',
            },
          }),
          readParsedSchema,
        },
        formTemplateParser
      );

      await adapter.initialize();

      const parseSchema = adapter.getParseSchema('test-doc');
      const targetSchema = adapter.getTargetSchema('test-doc');
      const formSchema = adapter.getDocumentFormSchema('test-doc');
      const aliasDict = adapter.getAliasDictionary('contacts');

      expect(parseSchema).toBe(adapter.getParseSchema('test-doc'));
      expect(targetSchema).toBe(adapter.getTargetSchema('test-doc'));
      expect(formSchema).toBe(adapter.getDocumentFormSchema('test-doc'));
      expect(aliasDict).toBe(adapter.getAliasDictionary('contacts'));

      expect(Object.isFrozen(parseSchema)).toBe(true);
      expect(Object.isFrozen(parseSchema?.extractors)).toBe(true);
      expect(Object.isFrozen(targetSchema)).toBe(true);
      expect(Object.isFrozen(targetSchema?.fields)).toBe(true);
      expect(Object.isFrozen(targetSchema?.fields[0])).toBe(true);
      expect(Object.isFrozen(formSchema)).toBe(true);
      expect(Object.isFrozen(formSchema?.fields)).toBe(true);
      expect(Object.isFrozen(aliasDict)).toBe(true);
      expect(Object.isFrozen(aliasDict?.mappings)).toBe(true);
      expect(Object.isFrozen(aliasDict?.mappings['c-1'])).toBe(true);
    });
  });
});
