import { describe, it, expect, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import * as googleDrive from '@googleapis/drive';
import * as googleDocs from '@googleapis/docs';
import { OAuth2Client } from 'google-auth-library';
import {
  createSourceParserWiring,
} from './source-parser.wiring';
import { SourceParserService } from '../features/source-parser/domain';
import type { DriveSourceContextClientPort, FormExtractorPort } from '../features/source-parser';
import { GoogleDriveClient } from '../infrastructure/drive/drive-client';
import { GoogleDocsClient } from '../infrastructure/docs';
import { createAppCacheWiring } from './cache.wiring';

describe('source-parser.wiring', () => {
  const dummySpaceType = {
    id: 'projects',
    displayName: 'Projects',
    spaceSchema: { allowedDocumentTypes: ['communication-project'], defaultDocumentType: 'communication-project' },
    storageConfig: {
      provider: 'google_drive',
      fetchMethod: 'shared_drives',
    },
  };

  const mockSpaceTypesProvider = {
    getAllTypes: vi.fn().mockReturnValue([dummySpaceType]),
  };

  const mockDriveClient = {
    getFile: vi.fn().mockResolvedValue({ id: 'file-1', name: 'File.pdf', parents: [] }),
    listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
  } as unknown as GoogleDriveClient;

  it('creates default singleton and per-request factory for SourceParser', async () => {
    const wiring = createSourceParserWiring({
      spaceTypesProvider: mockSpaceTypesProvider,
      driveClient: mockDriveClient,
    });

    expect(wiring.sourceParser).toBeInstanceOf(SourceParserService);
    expect(typeof wiring.createSourceParser).toBe('function');
    expect(wiring.parseSchemaRegistry).toBeDefined();
    expect(typeof wiring.parseSchemaRegistry.initialize).toBe('function');

    const reqParser = wiring.createSourceParser({});
    expect(reqParser).toBeInstanceOf(SourceParserService);
  });

  it('passes canonicalOptionsProvider to per-request SourceParserService', () => {
    const mockCanonicalProvider = {
      getCanonicalOptions: vi.fn(),
    };
    const wiring = createSourceParserWiring({
      spaceTypesProvider: mockSpaceTypesProvider,
      driveClient: mockDriveClient,
      getCanonicalOptionsProvider: () => mockCanonicalProvider,
    });

    const parser = wiring.createSourceParser({});
    expect(parser).toBeInstanceOf(SourceParserService);
  });

  it('uses driveContextClient when provided without importing Document DriveServicePort', async () => {
    const mockDriveContextClient: DriveSourceContextClientPort = {
      getFile: vi.fn().mockResolvedValue({
        id: 'file-mock',
        name: 'Mock.pdf',
        parents: [],
        driveId: 'drive-mock',
      }),
      listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
    };

    const wiring = createSourceParserWiring({
      spaceTypesProvider: mockSpaceTypesProvider,
      driveContextClient: mockDriveContextClient,
    });

    const result = await wiring.sourceParser.inferRouting({ items: [{ id: 'file-mock', origin: 'drive' }] });
    expect(mockDriveContextClient.getFile).toHaveBeenCalledWith('file-mock');
    expect(result.spaceTypeId).toBe('projects');
    expect(result.spaceIdOrName).toBe('drive-mock');
  });

  it('reads configuration.workspace.timeZone lazily at extractFields call time rather than wiring construction time (#307)', async () => {
    let loadedTimeZone: string | undefined = undefined;
    const mockWorkspaceConfigProvider = {
      getWorkspaceConfig: vi.fn().mockImplementation(async () =>
        loadedTimeZone !== undefined ? { timeZone: loadedTimeZone } : undefined
      ),
    };
    const mockManifestProvider = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/comm.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'comm',
        documentSchema: { fields: [{ key: 'date', type: 'string' }] },
        documentParseSchema: {
          extractors: [
            {
              source: 'drive',
              fields: { date: { from: 'drive.modifiedTime' } },
            },
          ],
        },
      }),
    };
    const mockDriveContextClient: DriveSourceContextClientPort = {
      getFile: vi.fn().mockResolvedValue({
        id: 'file-tz',
        name: 'Evening_Note.pdf',
        parents: [],
        modifiedTime: '2026-03-16T02:30:00Z',
      }),
      listSharedDrives: vi.fn().mockResolvedValue({ drives: [] }),
    };

    // Wiring constructed synchronously BEFORE initialize() / manifest load sets timeZone
    const wiring = createSourceParserWiring({
      spaceTypesProvider: mockSpaceTypesProvider,
      manifestProvider: mockManifestProvider,
      driveContextClient: mockDriveContextClient,
      workspaceConfigProvider: mockWorkspaceConfigProvider,
    });
    expect(mockWorkspaceConfigProvider.getWorkspaceConfig).not.toHaveBeenCalled();

    await wiring.parseSchemaRegistry.initialize();
    loadedTimeZone = 'America/New_York';

    const parser = wiring.createSourceParser({});
    const extracted = await parser.extractFields({
      documentTypeKey: 'comm',
      context: { items: [{ id: 'file-tz', origin: 'drive' }] },
    });

    expect(mockWorkspaceConfigProvider.getWorkspaceConfig).toHaveBeenCalled();
    expect(extracted.fields).toEqual({ date: '260315' });
  });

  it('wires HandlebarsAdapter, PdfProcessor, and DriveFormExtractorAdapter per request while supporting formExtractor and googleDocsFormReader overrides (#315)', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([400, 400]);
    const form = doc.getForm();
    const radio = form.createRadioGroup('Submittal Response');
    radio.addOptionToPage('No Exceptions Taken', doc.getPage(0), { x: 20, y: 300, width: 12, height: 12 });
    radio.select('No Exceptions Taken');
    const stampedBytes = await doc.save();

    const mockManifestProvider = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/submittal-arch.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'submittal-arch',
        documentSchema: {
          fields: [
            {
              key: 'action',
              type: 'string',
              options: { source: 'actions', key: 'key', name: 'name' },
            },
          ],
          options: {
            actions: [{ key: 'NET', name: 'No Exceptions Taken' }],
          },
        },
        documentFormSchema: {
          fields: {
            'Submittal Response': { template: '{{action.name}}' },
          },
        },
        documentParseSchema: {
          extractors: [{ source: 'form' }],
        },
      }),
    };

    const getFileSpy = vi.spyOn(GoogleDriveClient.prototype, 'getFile').mockResolvedValue({
      id: 'pdf-1',
      name: 'Stamped.pdf',
      mimeType: 'application/pdf',
      parents: [],
    });
    const downloadMediaSpy = vi
      .spyOn(GoogleDriveClient.prototype, 'downloadFileMedia')
      .mockResolvedValue(stampedBytes);

    try {
      // Production mode (no driveContextClient): uses per-request GoogleDriveClient for both metadata & media
      const wiring = createSourceParserWiring({
        spaceTypesProvider: mockSpaceTypesProvider,
        manifestProvider: mockManifestProvider,
      });

      await wiring.parseSchemaRegistry.initialize();

      const req1Parser = wiring.createSourceParser({ userOAuthToken: 'token-1' });
      const res1 = await req1Parser.extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'pdf-1', origin: 'drive' }] },
      });
      expect(res1.fields.action).toBe('NET');

      // Second request has fresh DriveFormExtractorAdapter cache
      const req2Parser = wiring.createSourceParser({ userOAuthToken: 'token-2' });
      const res2 = await req2Parser.extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'pdf-1', origin: 'drive' }] },
      });
      expect(res2.fields.action).toBe('NET');
      expect(getFileSpy).toHaveBeenCalledTimes(2);
      expect(downloadMediaSpy).toHaveBeenCalledTimes(2);

      // With driveContextClient mock + googleDocsFormReader slot
      const mockDriveContextClient: DriveSourceContextClientPort = {
        getFile: vi.fn().mockResolvedValue({
          id: 'gdoc-1',
          name: 'Cover Sheet',
          mimeType: 'application/vnd.google-apps.document',
          parents: [],
        }),
      };
      const googleDocsFormReader = {
        extractDocumentFormFields: vi.fn().mockResolvedValue({
          widgetCount: 1,
          fields: { 'Submittal Response': 'No Exceptions Taken' },
        }),
      };
      const docsWiring = createSourceParserWiring({
        spaceTypesProvider: mockSpaceTypesProvider,
        manifestProvider: mockManifestProvider,
        driveContextClient: mockDriveContextClient,
        googleDocsFormReader,
      });
      await docsWiring.parseSchemaRegistry.initialize();
      const docsRes = await docsWiring.createSourceParser({}).extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'gdoc-1', origin: 'drive' }] },
      });
      expect(docsRes.fields.action).toBe('NET');
      expect(googleDocsFormReader.extractDocumentFormFields).toHaveBeenCalledWith('gdoc-1');

      // With explicit formExtractor override
      const overrideExtractor: FormExtractorPort = {
        extractFormFields: vi.fn().mockResolvedValue({
          status: 'ok',
          widgetCount: 1,
          fields: { 'Submittal Response': 'NET' },
        }),
      };
      const overrideWiring = createSourceParserWiring({
        spaceTypesProvider: mockSpaceTypesProvider,
        manifestProvider: mockManifestProvider,
        driveContextClient: {
          getFile: vi.fn().mockResolvedValue({
            id: 'pdf-override',
            name: 'Override.pdf',
            mimeType: 'application/pdf',
            parents: [],
          }),
        },
        formExtractor: overrideExtractor,
      });
      await overrideWiring.parseSchemaRegistry.initialize();
      const overrideRes = await overrideWiring.createSourceParser({}).extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'pdf-override', origin: 'drive' }] },
      });
      expect(overrideRes.fields.action).toBe('NET');
      expect(overrideExtractor.extractFormFields).toHaveBeenCalledWith({
        id: 'pdf-override',
        mimeType: 'application/pdf',
      });
    } finally {
      getFileSpy.mockRestore();
      downloadMediaSpy.mockRestore();
    }
  });

  it('resolves FormTemplateParserPort from templateEvaluator option when parseMustacheTemplate is present', async () => {
    const customParseMustache = vi.fn().mockReturnValue({
      tokens: [{ original: 'action.name', parts: ['action', 'name'] }],
      literals: ['', ''],
    });
    const wiring = createSourceParserWiring({
      spaceTypesProvider: { getAllTypes: () => [] },
      manifestProvider: {
        getRawManifest: vi.fn().mockResolvedValue({
          documentTypes: ['./types/submittal-arch.json'],
        }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'submittal-arch',
          documentSchema: {
            fields: [
              {
                key: 'action',
                type: 'string',
                options: { source: 'actions', key: 'key', name: 'name' },
              },
            ],
            options: {
              actions: [{ key: 'NET', name: 'No Exceptions Taken' }],
            },
          },
          documentFormSchema: {
            fields: {
              'Submittal Response': { template: '{{action.name}}' },
            },
          },
          documentParseSchema: {
            extractors: [{ source: 'form' }],
          },
        }),
      },
      templateEvaluator: {
        parseMustacheTemplate: customParseMustache,
      },
    });

    await wiring.parseSchemaRegistry.initialize();
    expect(customParseMustache).toHaveBeenCalledWith('{{action.name}}');

    // Non-matching templateEvaluator falls back cleanly to default HandlebarsAdapter
    const fallbackWiring = createSourceParserWiring({
      spaceTypesProvider: { getAllTypes: () => [] },
      manifestProvider: {
        getRawManifest: vi.fn().mockResolvedValue({
          documentTypes: ['./types/submittal-arch.json'],
        }),
        readParsedSchema: vi.fn().mockResolvedValue({
          key: 'submittal-arch',
          documentSchema: {
            fields: [{ key: 'date', type: 'string' }],
          },
          documentFormSchema: {
            fields: {
              Date: { template: '{{date}}' },
            },
          },
        }),
      },
      templateEvaluator: { evaluate: vi.fn() },
    });

    await expect(fallbackWiring.parseSchemaRegistry.initialize()).resolves.toBeUndefined();
  });

  it('wires docsClient override and shares one per-request OAuth2Client across GoogleDriveClient and GoogleDocsClient from userOAuthToken ?? gmail.accessToken (#321)', async () => {
    const mockManifestProvider = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/submittal-arch.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'submittal-arch',
        documentSchema: {
          fields: [
            { key: 'section', type: 'string', pattern: '^\\d{6}$' },
            { key: 'number', type: 'string', pattern: '^\\d{3,}$' },
            { key: 'revision', type: 'string', minLength: 1, pattern: '^.*\\S+.*$' },
          ],
        },
        documentFormSchema: {
          fields: {
            'Submittal No': { template: '{{section}}-{{number}}-{{revision}}' },
          },
        },
        documentParseSchema: {
          extractors: [{ source: 'form' }],
        },
      }),
    };

    // 1. docsClient override takes precedence even when per-request context has userOAuthToken
    const mockDocsClient = {
      extractDocumentFormFields: vi.fn().mockResolvedValue({
        widgetCount: 1,
        fields: { 'Submittal No': '071200-001-1' },
      }),
    } as unknown as GoogleDocsClient;
    const driveContextMock: DriveSourceContextClientPort = {
      getFile: vi.fn().mockResolvedValue({
        id: 'gdoc-override-1',
        name: 'Cover Sheet',
        mimeType: 'application/vnd.google-apps.document',
        parents: [],
      }),
    };
    const overrideWiring = createSourceParserWiring({
      spaceTypesProvider: mockSpaceTypesProvider,
      manifestProvider: mockManifestProvider,
      driveContextClient: driveContextMock,
      docsClient: mockDocsClient,
    });
    await overrideWiring.parseSchemaRegistry.initialize();

    const overrideRes = await overrideWiring
      .createSourceParser({ userOAuthToken: 'ya29.override-cred' })
      .extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'gdoc-override-1', origin: 'drive' }] },
      });
    expect(overrideRes.fields).toEqual({
      section: '071200',
      number: '001',
      revision: '1',
    });
    expect(mockDocsClient.extractDocumentFormFields).toHaveBeenCalledWith('gdoc-override-1');

    // 2. Without docsClient/driveContextClient overrides, createSourceParser builds ONE shared OAuth2Client per request
    //    using userOAuthToken ?? gmail.accessToken
    const driveSpy = vi.spyOn(googleDrive, 'drive');
    const docsSpy = vi.spyOn(googleDocs, 'docs');
    try {
      const prodWiring = createSourceParserWiring({
        spaceTypesProvider: mockSpaceTypesProvider,
        manifestProvider: mockManifestProvider,
      });
      await prodWiring.parseSchemaRegistry.initialize();

      driveSpy.mockClear();
      docsSpy.mockClear();
      prodWiring.createSourceParser({
        gmail: { accessToken: 'ya29.gmail-fallback-cred' },
      });

      expect(driveSpy).toHaveBeenCalledTimes(1);
      expect(docsSpy).toHaveBeenCalledTimes(1);
      const driveAuth = driveSpy.mock.calls[0]?.[0]?.auth as unknown;
      const docsAuth = docsSpy.mock.calls[0]?.[0]?.auth as unknown;
      expect(driveAuth).toBeInstanceOf(OAuth2Client);
      expect(docsAuth).toBe(driveAuth);
      expect((docsAuth as OAuth2Client).credentials.access_token).toBe('ya29.gmail-fallback-cred');
    } finally {
      driveSpy.mockRestore();
      docsSpy.mockRestore();
    }
  });

  it('wires configProvider.getMaxInMemoryFileBytes into fallback PdfProcessor and DriveFormExtractorAdapter (#372)', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const pdfBytes = await doc.save();

    const mockManifestProvider = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/submittal-arch.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'submittal-arch',
        documentSchema: {
          fields: [
            { key: 'section', type: 'string', pattern: '^\\d{6}$' },
            { key: 'number', type: 'string', pattern: '^\\d{3,}$' },
          ],
        },
        documentFormSchema: {
          fields: {
            'Submittal No': { template: '{{section}}-{{number}}' },
          },
        },
        documentParseSchema: {
          extractors: [{ source: 'form' }],
        },
      }),
    };

    const getFileSpy = vi.spyOn(GoogleDriveClient.prototype, 'getFile').mockResolvedValue({
      id: 'oversized-pdf-1',
      name: '071200-001_Huge.pdf',
      mimeType: 'application/pdf',
      parents: [],
    });
    const downloadMediaSpy = vi
      .spyOn(GoogleDriveClient.prototype, 'downloadFileMedia')
      .mockResolvedValue(pdfBytes);

    try {
      const wiring = createSourceParserWiring({
        spaceTypesProvider: mockSpaceTypesProvider,
        manifestProvider: mockManifestProvider,
        configProvider: {
          getDriveConfig: vi.fn().mockResolvedValue(undefined),
          getMaxInMemoryFileBytes: vi.fn().mockResolvedValue(pdfBytes.byteLength - 1),
        },
      });
      await wiring.parseSchemaRegistry.initialize();

      const res = await wiring.createSourceParser({}).extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'oversized-pdf-1', origin: 'drive' }] },
      });

      expect(res.statusMessages).toEqual([
        'Could not read document form fields because the file exceeds the maximum in-memory size limit; you can enter them manually.',
      ]);
    } finally {
      getFileSpy.mockRestore();
      downloadMediaSpy.mockRestore();
    }
  });

  it('wraps per-request DriveSourceContextClientPort in CachingDriveSourceContextClientAdapter when getCacheSession is provided', async () => {
    const cacheWiring = createAppCacheWiring();
    const driveContextClient: DriveSourceContextClientPort = {
      getFile: vi.fn().mockResolvedValue({
        id: 'file-1',
        name: 'Submittal.pdf',
        parents: ['drive-proj-1'],
        driveId: 'drive-proj-1',
      }),
      listSharedDrives: vi.fn().mockResolvedValue({
        drives: [{ id: 'drive-proj-1', name: 'Project 1001 Alpha' }],
      }),
    };

    const wiring = createSourceParserWiring({
      spaceTypesProvider: mockSpaceTypesProvider,
      driveContextClient,
      getCacheSession: cacheWiring.getSession,
    });

    const parser1 = wiring.createSourceParser({ principalKey: 'user:alice', userOAuthToken: 'tok-1' });
    const parser2 = wiring.createSourceParser({ principalKey: 'user:alice', userOAuthToken: 'tok-2' });

    await parser1.inferRouting({ items: [{ id: 'file-1', origin: 'drive' }] });
    await parser2.inferRouting({ items: [{ id: 'file-1', origin: 'drive' }] });

    expect(driveContextClient.getFile).toHaveBeenCalledTimes(1);
    expect(driveContextClient.listSharedDrives).toHaveBeenCalledTimes(1);
  });

  it('wraps both default DriveFormExtractorAdapter and injected formExtractor in CachingFormExtractorAdapter when getCacheSession is provided', async () => {
    const cacheWiring = createAppCacheWiring();
    const pdfBytes = await (async () => {
      const doc = await PDFDocument.create();
      doc.addPage([200, 200]);
      const tf = doc.getForm().createTextField('Submittal Response');
      tf.addToPage(doc.getPage(0), { x: 10, y: 10, width: 100, height: 20 });
      tf.setText('NET');
      return doc.save();
    })();

    const mockManifestProvider = {
      getRawManifest: vi.fn().mockResolvedValue({
        documentTypes: ['./types/submittal-arch.json'],
      }),
      readParsedSchema: vi.fn().mockResolvedValue({
        key: 'submittal-arch',
        documentSchema: { fields: [{ key: 'action', type: 'string' }] },
        documentFormSchema: {
          fields: {
            'Submittal Response': { template: '{{action}}' },
          },
        },
        documentParseSchema: {
          extractors: [{ source: 'form' }],
        },
      }),
    };

    const driveContextClient: DriveSourceContextClientPort = {
      getFile: vi.fn().mockResolvedValue({
        id: 'pdf-cached-1',
        name: 'Submittal.pdf',
        mimeType: 'application/pdf',
        parents: [],
        size: pdfBytes.byteLength,
      }),
    };

    // 1. Default DriveFormExtractorAdapter path
    const downloadMediaSpy = vi
      .spyOn(GoogleDriveClient.prototype, 'downloadFileMedia')
      .mockResolvedValue(pdfBytes);

    try {
      const defaultWiring = createSourceParserWiring({
        spaceTypesProvider: mockSpaceTypesProvider,
        manifestProvider: mockManifestProvider,
        driveContextClient,
        getCacheSession: cacheWiring.getSession,
      });
      await defaultWiring.parseSchemaRegistry.initialize();

      const alice1 = defaultWiring.createSourceParser({ principalKey: 'user:alice', userOAuthToken: 'tok-1' });
      const alice2 = defaultWiring.createSourceParser({ principalKey: 'user:alice', userOAuthToken: 'tok-2' });
      const bob1 = defaultWiring.createSourceParser({ principalKey: 'user:bob', userOAuthToken: 'tok-3' });

      const r1 = await alice1.extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'pdf-cached-1', origin: 'drive' }] },
      });
      const r2 = await alice2.extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'pdf-cached-1', origin: 'drive' }] },
      });
      const r3 = await bob1.extractFields({
        documentTypeKey: 'submittal-arch',
        context: { items: [{ id: 'pdf-cached-1', origin: 'drive' }] },
      });

      expect(r1.fields.action).toBe('NET');
      expect(r2.fields.action).toBe('NET');
      expect(r3.fields.action).toBe('NET');
      expect(downloadMediaSpy).toHaveBeenCalledTimes(2);
    } finally {
      downloadMediaSpy.mockRestore();
    }

    // 2. Injected options.formExtractor override path
    const overrideExtractor: FormExtractorPort = {
      extractFormFields: vi.fn().mockResolvedValue({
        status: 'ok',
        widgetCount: 1,
        fields: { 'Submittal Response': 'OverrideNET' },
      }),
    };
    const overrideWiring = createSourceParserWiring({
      spaceTypesProvider: mockSpaceTypesProvider,
      manifestProvider: mockManifestProvider,
      driveContextClient,
      formExtractor: overrideExtractor,
      getCacheSession: cacheWiring.getSession,
    });
    await overrideWiring.parseSchemaRegistry.initialize();

    const o1 = overrideWiring.createSourceParser({ principalKey: 'user:carol' });
    const o2 = overrideWiring.createSourceParser({ principalKey: 'user:carol' });
    expect(
      (await o1.extractFields({ documentTypeKey: 'submittal-arch', context: { items: [{ id: 'pdf-cached-1', origin: 'drive' }] } })).fields.action
    ).toBe('OverrideNET');
    expect(
      (await o2.extractFields({ documentTypeKey: 'submittal-arch', context: { items: [{ id: 'pdf-cached-1', origin: 'drive' }] } })).fields.action
    ).toBe('OverrideNET');
    expect(overrideExtractor.extractFormFields).toHaveBeenCalledTimes(1);
  });
});
