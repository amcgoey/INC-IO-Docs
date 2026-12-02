import * as path from 'node:path';
import type { GoogleAuth, OAuth2Client } from 'google-auth-library';
// nosemgrep: adapter-leakage-warning
import type { drive_v3 } from '@googleapis/drive';
// nosemgrep: adapter-leakage-warning
import type { sheets_v4 } from '@googleapis/sheets';
import { createAppCacheWiring, type AppCacheWiring } from '../../../src/app/cache.wiring';
import { createDocumentLogWiring, type DocumentLogWiring } from '../../../src/app/document-log.wiring';
import {
  createDocumentSpaceFeatureWiring,
  createDocumentSpaceServiceFactory,
  memoizeDocumentSpaceServiceFactory,
  type DocumentSpaceFeatureWiring,
} from '../../../src/app/document-space.wiring';
import {
  createDocumentFeatureWiring,
  createDocumentServiceFactory,
} from '../../../src/app/document.wiring';
import {
  createLookupOptionsWiring,
  type LookupOptionsWiring,
} from '../../../src/app/lookup-options.wiring';
import type { CompositeManifestProvider } from '../../../src/app/server';
import {
  createSourceParserWiring,
  type SourceParserWiring,
} from '../../../src/app/source-parser.wiring';
import type {
  DocumentServiceFactory,
  DocumentSpaceServiceFactory,
} from '../../../src/app/ui-process-manager.wiring';
import { createRetryableInitializer } from '../../../src/app/workspace-addon.wiring';
import type {
  CompiledSchemaRegistryPort,
  DocumentSchemaRegistryPort,
  TemplateEvaluatorPort,
} from '../../../src/features/document/ports';
import { GoogleDriveClient } from '../../../src/infrastructure/drive/drive-client';
import type { CacheStore } from '../../../src/infrastructure/cache/cache-store';
import type { WorkspaceExecutionContext } from '../../../src/infrastructure/workspace-addon/context';
import {
  AppManifestProvider,
  createMaxInMemoryFileBytesProvider,
} from '../../../src/infrastructure/manifest/app-manifest-provider';
import { PdfProcessor } from '../../../src/infrastructure/pdf/pdf-processor';
import { GoogleSheetsClient } from '../../../src/infrastructure/sheets';
import { HandlebarsAdapter } from '../../../src/infrastructure/template-engine/handlebars-adapter';
import {
  createApiCallTracker,
  type ApiCallTracker,
} from './api-counter';
import {
  createLiveDriveApi,
  resolveLiveGoogleAuth,
} from './auth-clients';
import {
  DEFAULT_LIVE_RETRY_OPTIONS,
  createLiveSheetsApi,
  type LiveSheetsRetryOptions,
} from './sheets-helpers';

const DEFAULT_LIVE_LOOKUP_TIMEOUT_MS = 25_000;

export interface LiveAppWiringOptions {
  auth?: OAuth2Client | GoogleAuth | undefined;
  retryOptions?: LiveSheetsRetryOptions | undefined;
  lookupTimeoutMs?: number | undefined;
  manifestPath?: string | undefined;
  manifestProvider?: CompositeManifestProvider | undefined;
  driveApi?: drive_v3.Drive | undefined;
  sheetsApi?: sheets_v4.Sheets | undefined;
  apiTracker?: ApiCallTracker | undefined;
  templateEvaluator?: TemplateEvaluatorPort | undefined;
  pdfProcessor?: PdfProcessor | undefined;
  cacheStore?: CacheStore | undefined;
  cacheEnabled?: boolean | undefined;
}

export interface LiveAppWiring {
  apiTracker: ApiCallTracker;
  cacheWiring?: AppCacheWiring | undefined;
  driveApi: drive_v3.Drive;
  driveClient: GoogleDriveClient;
  sheetsApi: sheets_v4.Sheets;
  sheetsClient: GoogleSheetsClient;
  manifestProvider: CompositeManifestProvider;
  pdfProcessor: PdfProcessor;
  documentSchemaRegistry: DocumentSchemaRegistryPort;
  compiledSchemaRegistry: CompiledSchemaRegistryPort;
  documentSpaceWiring: DocumentSpaceFeatureWiring;
  createDocumentSpaceService: DocumentSpaceServiceFactory;
  logWiring: DocumentLogWiring;
  lookupOptionsWiring: LookupOptionsWiring;
  sourceParserWiring: SourceParserWiring;
  documentServiceFactory: DocumentServiceFactory;
  lookupTimeoutMs: number;
}

function assertNoUncapturedOAuthToken(
  context: WorkspaceExecutionContext | undefined,
  hasInstrumentedOverrides: boolean,
  caller: string
): void {
  if (context?.userOAuthToken && !hasInstrumentedOverrides) {
    throw new Error(
      `LiveAppWiring (${caller}): context.userOAuthToken cannot be used alongside apiTracker without instrumented overrides; use a synthetic principalKey without userOAuthToken.`
    );
  }
}

/**
 * Creates the application/feature wiring facade for live E2E tests, matching `Workspace Addon`
 * wiring (`getOptionTablePort`, `getDocumentSpaceService`, `memoizeDocumentSpaceServiceFactory`,
 * and injectable `lookupTimeoutMs`, defaulting to `25,000 ms`) with Sheets/Drive API-call-count
 * instrumentation.
 */
export async function createLiveAppWiring(
  options?: LiveAppWiringOptions
): Promise<LiveAppWiring> {
  const apiTracker = options?.apiTracker ?? createApiCallTracker();
  const shouldEnableCache = options?.cacheEnabled === true || options?.cacheStore !== undefined;
  const cacheWiring = shouldEnableCache
    ? createAppCacheWiring({
        store: options?.cacheStore,
        enabled: options?.cacheEnabled,
      })
    : undefined;
  const getCacheSession = cacheWiring?.getSession;
  const cacheStore = cacheWiring?.store;
  const retryOptions = options?.retryOptions ?? DEFAULT_LIVE_RETRY_OPTIONS;
  const resolvedAuth =
    options?.driveApi && options?.sheetsApi
      ? undefined
      : (options?.auth ?? resolveLiveGoogleAuth());

  const rawDriveApi = options?.driveApi ?? createLiveDriveApi(resolvedAuth!);
  const driveApi = apiTracker.instrumentDriveApi(rawDriveApi);
  const driveClient = new GoogleDriveClient({
    drive: driveApi,
    retryOptions,
  });

  const rawSheetsApi = options?.sheetsApi ?? createLiveSheetsApi(resolvedAuth!);
  const sheetsApi = apiTracker.instrumentSheetsApi(rawSheetsApi);
  const sheetsClient = new GoogleSheetsClient({
    sheets: sheetsApi,
    retryOptions,
  });

  const manifestProvider: CompositeManifestProvider =
    options?.manifestProvider ??
    new AppManifestProvider({
      manifestPath:
        options?.manifestPath ?? path.resolve(__dirname, '../../../assets/manifest.json'),
    });

  const handlebars = options?.templateEvaluator ?? new HandlebarsAdapter();
  const pdfProcessor =
    options?.pdfProcessor ??
    new PdfProcessor({
      getMaxInMemoryFileBytes: createMaxInMemoryFileBytesProvider(manifestProvider),
    });

  const { documentSchemaRegistry, compiledSchemaRegistry } = createDocumentFeatureWiring({
    manifestProvider,
    templateEvaluator: handlebars,
  });
  await compiledSchemaRegistry.initialize();

  const documentSpaceWiring = createDocumentSpaceFeatureWiring({
    rawManifestProvider: manifestProvider,
    driveClient,
  });
  await documentSpaceWiring.documentSpaceService.initialize();

  const rawCreateDocumentSpaceService = memoizeDocumentSpaceServiceFactory(
    createDocumentSpaceServiceFactory({
      documentSpaceRegistry: documentSpaceWiring.documentSpaceRegistry,
      configProvider: manifestProvider,
      driveClient,
      ...(getCacheSession ? { getCacheSession } : {}),
    })
  );
  const createDocumentSpaceService: DocumentSpaceServiceFactory = async (context) => {
    assertNoUncapturedOAuthToken(context, false, 'createDocumentSpaceService');
    return rawCreateDocumentSpaceService(context);
  };

  const rawLogWiring = createDocumentLogWiring({
    manifestProvider,
    driveClient,
    sheetsClient,
    configProvider: manifestProvider,
    templateEvaluator: handlebars,
    ...(cacheStore ? { cacheStore } : {}),
    ...(getCacheSession ? { getCacheSession } : {}),
  });
  const logWiring: DocumentLogWiring = {
    ...rawLogWiring,
    createDocumentLogService: (context, overrides) => {
      assertNoUncapturedOAuthToken(
        context,
        Boolean(overrides?.documentLogService || (overrides?.driveClient && overrides?.sheetsClient)),
        'logWiring.createDocumentLogService'
      );
      return rawLogWiring.createDocumentLogService(context, overrides);
    },
    getPerRequestService: (context, overrides) => {
      assertNoUncapturedOAuthToken(
        context,
        Boolean(overrides?.documentLogService || (overrides?.driveClient && overrides?.sheetsClient)),
        'logWiring.getPerRequestService'
      );
      return rawLogWiring.getPerRequestService(context, overrides);
    },
    createPerRequestActivityHandler: (context, overrides) => {
      assertNoUncapturedOAuthToken(
        context,
        Boolean(overrides?.documentLogService || (overrides?.driveClient && overrides?.sheetsClient)),
        'logWiring.createPerRequestActivityHandler'
      );
      return rawLogWiring.createPerRequestActivityHandler(context, overrides);
    },
    createUiProcessDocumentLogPort: (context, opts) => {
      assertNoUncapturedOAuthToken(
        context,
        Boolean(
          opts?.overrides?.documentLogService ||
            (opts?.overrides?.driveClient && opts?.overrides?.sheetsClient)
        ),
        'logWiring.createUiProcessDocumentLogPort'
      );
      return rawLogWiring.createUiProcessDocumentLogPort(context, opts);
    },
    createUiContextQueryPort: (context, opts) => {
      assertNoUncapturedOAuthToken(
        context,
        Boolean(
          opts?.overrides?.documentLogService ||
            (opts?.overrides?.driveClient && opts?.overrides?.sheetsClient)
        ),
        'logWiring.createUiContextQueryPort'
      );
      return rawLogWiring.createUiContextQueryPort(context, opts);
    },
  };
  const ensureDocumentLogInitialized = createRetryableInitializer(() =>
    logWiring.logSchemaRegistry.initialize()
  );
  await ensureDocumentLogInitialized();

  const lookupTimeoutMs = options?.lookupTimeoutMs ?? DEFAULT_LIVE_LOOKUP_TIMEOUT_MS;

  const rawLookupOptionsWiring = createLookupOptionsWiring({
    manifestProvider,
    documentSchemaRegistry,
    driveClient,
    configProvider: manifestProvider,
    timeoutMs: lookupTimeoutMs,
    getDocumentLogService: (ctx) => logWiring.getPerRequestService(ctx),
    ensureDocumentLogInitialized,
    getDocumentSpaceService: (ctx) => createDocumentSpaceService(ctx),
    ...(getCacheSession ? { getCacheSession } : {}),
  });
  const lookupOptionsWiring: LookupOptionsWiring = {
    manifestPort: rawLookupOptionsWiring.manifestPort,
    createLookupOptions: (context) => {
      assertNoUncapturedOAuthToken(context, false, 'lookupOptionsWiring.createLookupOptions');
      return rawLookupOptionsWiring.createLookupOptions(context);
    },
    getPerRequestLookupOptions: (context) => {
      assertNoUncapturedOAuthToken(context, false, 'lookupOptionsWiring.getPerRequestLookupOptions');
      return rawLookupOptionsWiring.getPerRequestLookupOptions(context);
    },
    createOptionsFetcher: (context) => {
      assertNoUncapturedOAuthToken(context, false, 'lookupOptionsWiring.createOptionsFetcher');
      return rawLookupOptionsWiring.createOptionsFetcher(context);
    },
    createDynamicValidator: (context) => {
      assertNoUncapturedOAuthToken(context, false, 'lookupOptionsWiring.createDynamicValidator');
      return rawLookupOptionsWiring.createDynamicValidator(context);
    },
    createOptionTableResolver: (context) => {
      assertNoUncapturedOAuthToken(context, false, 'lookupOptionsWiring.createOptionTableResolver');
      return rawLookupOptionsWiring.createOptionTableResolver(context);
    },
    createCanonicalOptionsProvider: (context) => {
      assertNoUncapturedOAuthToken(
        context,
        false,
        'lookupOptionsWiring.createCanonicalOptionsProvider'
      );
      return rawLookupOptionsWiring.createCanonicalOptionsProvider(context);
    },
    createLockedFieldsResolver: (context) => {
      assertNoUncapturedOAuthToken(context, false, 'lookupOptionsWiring.createLockedFieldsResolver');
      return rawLookupOptionsWiring.createLockedFieldsResolver(context);
    },
  };

  const rawSourceParserWiring = createSourceParserWiring({
    spaceTypesProvider: documentSpaceWiring.documentSpaceService,
    manifestProvider,
    driveClient,
    configProvider: manifestProvider,
    templateEvaluator: handlebars,
    pdfProcessor,
    getCanonicalOptionsProvider: (ctx) =>
      lookupOptionsWiring.createCanonicalOptionsProvider(ctx),
    ...(getCacheSession ? { getCacheSession } : {}),
  });
  const sourceParserWiring: SourceParserWiring = {
    ...rawSourceParserWiring,
    createSourceParser: (context, overrides) => {
      assertNoUncapturedOAuthToken(context, false, 'sourceParserWiring.createSourceParser');
      return rawSourceParserWiring.createSourceParser(context, overrides);
    },
  };
  await sourceParserWiring.parseSchemaRegistry.initialize();

  const rawDocumentServiceFactory = createDocumentServiceFactory({
    manifestProvider,
    documentSchemaRegistry,
    templateEvaluator: handlebars,
    compiledSchemaRegistry,
    configProvider: manifestProvider,
    driveClient,
    pdfProcessor,
    documentLogService: logWiring.documentLogService,
    ensureDocumentLogInitialized,
    getDynamicValidator: (requestContext) =>
      lookupOptionsWiring.createDynamicValidator(requestContext),
    getOptionTablePort: (requestContext) =>
      lookupOptionsWiring.createOptionTableResolver(requestContext),
    getDocumentSpaceService: (ctx) => createDocumentSpaceService(ctx),
    lookupTimeoutMs,
    ...(cacheStore ? { cacheStore } : {}),
    ...(getCacheSession ? { getCacheSession } : {}),
    createAdditionalActivityHandlers: async (context, requestContext) => {
      await ensureDocumentLogInitialized();
      const effectiveCtx = requestContext ?? context;
      const sharedLookup = lookupOptionsWiring.getPerRequestLookupOptions(effectiveCtx);
      return [
        logWiring.createPerRequestActivityHandler(effectiveCtx, {
          ...(context.selectedLogId !== undefined
            ? { selectedLogId: context.selectedLogId }
            : {}),
          onWriteLogSuccess: () => sharedLookup.invalidate(),
        }),
      ];
    },
  });
  const documentServiceFactory: DocumentServiceFactory = async (context, requestContext) => {
    assertNoUncapturedOAuthToken(context, false, 'documentServiceFactory');
    assertNoUncapturedOAuthToken(requestContext, false, 'documentServiceFactory');
    return rawDocumentServiceFactory(context, requestContext);
  };

  return {
    apiTracker,
    ...(cacheWiring ? { cacheWiring } : {}),
    driveApi,
    driveClient,
    sheetsApi,
    sheetsClient,
    manifestProvider,
    pdfProcessor,
    documentSchemaRegistry,
    compiledSchemaRegistry,
    documentSpaceWiring,
    createDocumentSpaceService,
    logWiring,
    lookupOptionsWiring,
    sourceParserWiring,
    documentServiceFactory,
    lookupTimeoutMs,
  };
}
