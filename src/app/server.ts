import { TypeSystemPolicy } from '@sinclair/typebox/system';
import { createHttpServer, type HttpServer } from '../infrastructure/http';
import {
  AppManifestProvider,
  createMaxInMemoryFileBytesProvider,
  DEFAULT_MAX_IN_MEMORY_FILE_BYTES,
  resolveMaxInMemoryFileBytesFromEnv,
} from '../infrastructure/manifest/app-manifest-provider';
import { HandlebarsAdapter } from '../infrastructure/template-engine/handlebars-adapter';
import { GoogleDriveClient } from '../infrastructure/drive/drive-client';
import type { GoogleDocsClient } from '../infrastructure/docs';
import { GoogleGmailClient } from '../infrastructure/gmail/gmail-client';
import {
  createDocumentFeatureWiring,
  wireDocumentServicesAndRoutes,
  type InjectedDocumentService,
} from './document.wiring';
import {
  createDocumentSpaceFeatureWiring,
  createDocumentSpaceServiceFactory,
  memoizeDocumentSpaceServiceFactory,
} from './document-space.wiring';
import {
  createRetryableInitializer,
  wireWorkspaceAddonRoutes,
} from './workspace-addon.wiring';
import { createLookupOptionsWiring } from './lookup-options.wiring';
import { createSourceParserWiring } from './source-parser.wiring';
import { createDocumentLogWiring } from './document-log.wiring';
import { createManifestUiAdapter } from './schema-driven-ui.wiring';
import { PdfProcessor } from '../infrastructure/pdf/pdf-processor';
import type { SheetsClient, SheetsConfigProvider } from '../infrastructure/sheets';
import type { DocumentLogPort, LogSchemaRegistryPort } from '../features/document-log/ports';

import type { DocumentSpaceService } from '../features/document-space/domain';
import type {
  RawManifestProviderPort as SpaceRawManifestProviderPort,
  DocumentSpaceUiSchemaQueryPort,
  DocumentSpaceStoragePort,
} from '../features/document-space/ports';
import type {
  ActivityDispatcherPort,
  AppConfigurationProviderPort,
  DriveServicePort,
  DocumentSchemaRegistryPort,
  CompiledSchemaRegistryPort,
  TemplateEvaluatorPort,
  TemplateRegistryPort,
  RawManifestProviderPort,
} from '../features/document/ports';
import type {
  WorkspaceAuthVerifierPort,
  WorkspaceUserIdTokenVerifierPort,
} from '../infrastructure/workspace-addon/api';
import type { WorkspaceConfigProviderPort } from '../infrastructure/workspace-addon/config';
import type { DriveSourceContextClientPort } from '../features/source-parser/ports';
import type { CacheTelemetryLoggerPort } from '../infrastructure/cache/cache-telemetry';
import { createAppCacheWiring } from './cache.wiring';
import { resolvePickerConfig, type PickerConfig } from './ui-process-manager.wiring';

export type CompositeManifestProvider =
  AppConfigurationProviderPort &
  WorkspaceConfigProviderPort &
  RawManifestProviderPort &
  SpaceRawManifestProviderPort &
  Partial<SheetsConfigProvider>;

export interface AppOptions {
  manifestProvider?: CompositeManifestProvider | undefined;
  manifestPath?: string | undefined;
  documentSchemaRegistry?: DocumentSchemaRegistryPort | undefined;
  compiledSchemaRegistry?: CompiledSchemaRegistryPort | undefined;
  templateRegistry?: TemplateRegistryPort | undefined;
  activityEngine?: ActivityDispatcherPort | undefined;
  templateEvaluator?: TemplateEvaluatorPort | undefined;
  authVerifier?: WorkspaceAuthVerifierPort | undefined;
  userIdTokenVerifier?: WorkspaceUserIdTokenVerifierPort | undefined;
  driveService?: DriveServicePort | undefined;
  driveContextClient?: DriveSourceContextClientPort | undefined;
  gmailClient?: GoogleGmailClient | undefined;
  storageAdapter?: DocumentSpaceStoragePort | undefined;
  documentSpaceStoragePort?: DocumentSpaceStoragePort | undefined;
  documentSpaceService?: DocumentSpaceService | undefined;
  documentService?: InjectedDocumentService | undefined;
  sheetsClient?: SheetsClient | undefined;
  documentLogService?: DocumentLogPort | undefined;
  authorizationUrl?: string | undefined;
  logger?: boolean | undefined;
  skipSpaceValidation?: boolean | undefined;
  appBaseUrl?: string | undefined;
  pdfProcessor?: PdfProcessor | undefined;
  docsClient?: GoogleDocsClient | undefined;
  lookupTimeoutMs?: number | undefined;
  cacheTelemetryLogger?: CacheTelemetryLoggerPort | undefined;
  pickerUrl?: string | undefined;
  pickerEnv?: string | undefined;
  pickerConfig?: PickerConfig | undefined;
}

export interface AppInstance {
  server: HttpServer;
  documentService: InjectedDocumentService;
  documentSpaceService: DocumentSpaceService;
  documentSchemaRegistry: DocumentSchemaRegistryPort;
  compiledSchemaRegistry?: CompiledSchemaRegistryPort | undefined;
  templateRegistry?: TemplateRegistryPort | undefined;
  documentSpaceUiSchemaQuery?: DocumentSpaceUiSchemaQueryPort | undefined;
  documentLogService?: DocumentLogPort | undefined;
  logSchemaRegistry?: LogSchemaRegistryPort | undefined;
  initialize: () => Promise<void>;
  start: (port?: number, host?: string) => Promise<void>;
}

TypeSystemPolicy.ExactOptionalPropertyTypes = true;

export function createApp(options?: AppOptions): AppInstance {
  const pickerConfig = resolvePickerConfig(
    {
      ...(options?.pickerConfig !== undefined ? { pickerConfig: options.pickerConfig } : {}),
      ...(options?.pickerUrl !== undefined ? { pickerUrl: options.pickerUrl } : {}),
      ...(options?.pickerEnv !== undefined ? { pickerEnv: options.pickerEnv } : {}),
    },
    { requireInProduction: true }
  );

  const server = createHttpServer(options?.logger !== undefined ? { logger: options.logger } : {});
  const templateEvaluator = options?.templateEvaluator ?? new HandlebarsAdapter();

  let manifestProvider = options?.manifestProvider;
  if (!manifestProvider) {
    const manifestPath = options?.manifestPath ?? process.env.APP_MANIFEST_PATH;
    if (!options?.documentSchemaRegistry && !manifestPath) {
      throw new Error(
        'Manifest path is not defined. Please provide options.manifestPath or set the APP_MANIFEST_PATH environment variable.'
      );
    }
    if (manifestPath) {
      manifestProvider = new AppManifestProvider({ manifestPath });
    }
  }

  let documentSchemaRegistry: DocumentSchemaRegistryPort | undefined =
    options?.documentSchemaRegistry;
  let compiledSchemaRegistry: CompiledSchemaRegistryPort | undefined =
    options?.compiledSchemaRegistry;
  let templateRegistry: TemplateRegistryPort | undefined =
    options?.templateRegistry;

  if (manifestProvider) {
    const documentWiring = createDocumentFeatureWiring({
      manifestProvider,
      configProvider: manifestProvider,
      templateEvaluator,
      documentSchemaRegistry: options?.documentSchemaRegistry,
      compiledSchemaRegistry: options?.compiledSchemaRegistry,
      templateRegistry: options?.templateRegistry,
    });
    documentSchemaRegistry = documentWiring.documentSchemaRegistry;
    compiledSchemaRegistry = documentWiring.compiledSchemaRegistry;
    templateRegistry = documentWiring.templateRegistry;
  }

  if (!documentSchemaRegistry) {
    throw new Error('DocumentSchemaRegistry could not be initialized.');
  }

  const driveClient = new GoogleDriveClient({ configProvider: manifestProvider });

  const defaultAppConfigProvider: AppConfigurationProviderPort = {
    getDriveConfig: async () => undefined,
    getMaxInMemoryFileBytes: async () =>
      resolveMaxInMemoryFileBytesFromEnv() ?? DEFAULT_MAX_IN_MEMORY_FILE_BYTES,
  };

  const resolvedConfigProvider = manifestProvider ?? defaultAppConfigProvider;
  const pdfProcessor =
    options?.pdfProcessor ??
    new PdfProcessor({
      getMaxInMemoryFileBytes: createMaxInMemoryFileBytesProvider(resolvedConfigProvider),
    });

  const defaultSpaceRawManifestProvider: SpaceRawManifestProviderPort = {
    getRawManifest: async () => ({}),
  };

  const cacheWiring = createAppCacheWiring({
    telemetryLogger: options?.cacheTelemetryLogger,
    loggingEnabled: options?.logger,
  });

  const documentLogWiring = createDocumentLogWiring({
    manifestProvider,
    driveClient,
    sheetsClient: options?.sheetsClient,
    configProvider: resolvedConfigProvider,
    templateEvaluator,
    documentLogService: options?.documentLogService,
    cacheStore: cacheWiring.store,
    getCacheSession: cacheWiring.getSession,
  });

  const ensureDocumentLogInitialized = createRetryableInitializer(() =>
    documentLogWiring.logSchemaRegistry.initialize()
  );

  const storageAdapter = options?.storageAdapter ?? options?.documentSpaceStoragePort;
  const documentSpaceWiring = createDocumentSpaceFeatureWiring({
    rawManifestProvider: manifestProvider ?? defaultSpaceRawManifestProvider,
    storageAdapter,
    driveClient: storageAdapter ? undefined : driveClient,
  });
  const documentSpaceService =
    options?.documentSpaceService ??
    documentSpaceWiring.documentSpaceService;

  const createDocumentSpaceService = memoizeDocumentSpaceServiceFactory(
    options?.documentSpaceService
      ? () => options.documentSpaceService!
      : createDocumentSpaceServiceFactory({
          documentSpaceRegistry: documentSpaceWiring.documentSpaceRegistry,
          configProvider: resolvedConfigProvider,
          driveClient,
          storageAdapter,
          getCacheSession: cacheWiring.getSession,
        })
  );

  const lookupOptionsWiring = createLookupOptionsWiring({
    manifestProvider,
    documentSchemaRegistry,
    driveClient,
    configProvider: resolvedConfigProvider,
    ...(options?.lookupTimeoutMs !== undefined ? { timeoutMs: options.lookupTimeoutMs } : {}),
    getDocumentLogService: (requestContext) =>
      documentLogWiring.getPerRequestService(requestContext),
    ensureDocumentLogInitialized,
    getDocumentSpaceService: (requestContext) => createDocumentSpaceService(requestContext),
    getCacheSession: cacheWiring.getSession,
  });

  const documentService = wireDocumentServicesAndRoutes({
    server,
    driveClient,
    configProvider: resolvedConfigProvider,
    ...(manifestProvider !== undefined ? { manifestProvider } : {}),
    documentSchemaRegistry,
    templateEvaluator,
    driveService: options?.driveService,
    pdfProcessor,
    activityEngine: options?.activityEngine,
    documentService: options?.documentService,
    compiledSchemaRegistry,
    ...(templateRegistry !== undefined ? { templateRegistry } : {}),
    documentLogService: documentLogWiring.documentLogService,
    getDocumentLogService: (requestContext) =>
      documentLogWiring.getPerRequestService(requestContext),
    ensureDocumentLogInitialized,
    getDocumentSpaceService: (requestContext) => createDocumentSpaceService(requestContext),
    getDynamicValidator: (requestContext) =>
      lookupOptionsWiring.createDynamicValidator(requestContext),
    getOptionTablePort: (requestContext) =>
      lookupOptionsWiring.createOptionTableResolver(requestContext),
    getLookupOptions: (requestContext) =>
      lookupOptionsWiring.getPerRequestLookupOptions(requestContext),
    additionalActivityHandlers: [documentLogWiring.createActivityHandler()],
    createAdditionalActivityHandlers: async (lookupOptions, requestContext) => {
      await ensureDocumentLogInitialized();
      return [
        documentLogWiring.createPerRequestActivityHandler(requestContext, {
          onWriteLogSuccess: () => lookupOptions.invalidate(),
        }),
      ];
    },
    ...(options?.lookupTimeoutMs !== undefined ? { lookupTimeoutMs: options.lookupTimeoutMs } : {}),
    cacheStore: cacheWiring.store,
    cacheTelemetryLogger: cacheWiring.telemetryLogger,
  });

  const appBaseUrl = options?.appBaseUrl ?? process.env.APP_BASE_URL;

  const gmailClient = options?.gmailClient ?? new GoogleGmailClient();

  const spaceTypesProvider =
    documentSpaceService ??
    documentSpaceWiring.documentSpaceRegistry ?? {
      getAllTypes: () => [],
    };

  const sourceParserWiring = createSourceParserWiring({
    spaceTypesProvider,
    manifestProvider,
    driveClient,
    driveContextClient: options?.driveContextClient,
    configProvider: resolvedConfigProvider,
    workspaceConfigProvider: manifestProvider,
    templateEvaluator,
    pdfProcessor,
    getCacheSession: cacheWiring.getSession,
    ...(options?.docsClient !== undefined ? { docsClient: options.docsClient } : {}),
  });

  const schemaDrivenUiManifestAdapter = createManifestUiAdapter(
    manifestProvider ?? {
      getRawManifest: async () => ({}),
      readParsedSchema: async () => undefined,
    }
  );

  const workspaceAddonWiring = wireWorkspaceAddonRoutes({
    server,
    documentService: options?.documentService,
    documentSpaceService: options?.documentSpaceService,
    createDocumentSpaceService,
    authVerifier: options?.authVerifier,
    userIdTokenVerifier: options?.userIdTokenVerifier,
    configProvider: manifestProvider,
    manifestProvider,
    manifestAdapter: schemaDrivenUiManifestAdapter,
    appBaseUrl,
    compiledSchemaRegistry,
    documentSchemaRegistry,
    ...(templateRegistry !== undefined ? { templateRegistry } : {}),
    templateEvaluator,
    driveClient,
    gmailClient,
    documentSpaceRegistry: documentSpaceWiring.documentSpaceRegistry,
    storageAdapter,
    pdfProcessor,
    driveContextClient: options?.driveContextClient,
    ...(options?.docsClient !== undefined ? { docsClient: options.docsClient } : {}),
    ...(options?.sheetsClient !== undefined ? { sheetsClient: options.sheetsClient } : {}),
    ...(options?.documentLogService !== undefined
      ? { documentLogService: options.documentLogService }
      : {}),
    documentLogWiring,
    ensureDocumentLogInitialized,
    lookupOptionsWiring,
    sourceParser: sourceParserWiring.sourceParser,
    createSourceParser: sourceParserWiring.createSourceParser,
    cacheStore: cacheWiring.store,
    cacheTelemetryLogger: cacheWiring.telemetryLogger,
    getCacheSession: cacheWiring.getSession,
    ...(options?.lookupTimeoutMs !== undefined ? { lookupTimeoutMs: options.lookupTimeoutMs } : {}),
    ...(pickerConfig !== undefined ? { pickerConfig } : {}),
  });

  const initialize = async () => {
    await sourceParserWiring.parseSchemaRegistry.initialize();
    await documentLogWiring.logSchemaRegistry.initialize();
    if (workspaceAddonWiring.uiProcessManifestPort) {
      await workspaceAddonWiring.uiProcessManifestPort.initialize();
    }
    await lookupOptionsWiring.manifestPort.initialize?.();
    await schemaDrivenUiManifestAdapter.initialize();
    if (compiledSchemaRegistry) {
      await compiledSchemaRegistry.initialize();
    }
    if (templateRegistry?.initialize) {
      await templateRegistry.initialize();
    }
    const maybeDocService = documentService as { initialize?: unknown };
    if (typeof maybeDocService.initialize === 'function') {
      await (maybeDocService as { initialize: () => Promise<unknown> }).initialize();
    }
    await documentSpaceWiring.documentSpaceRegistry.initialize();
    await documentSpaceService.initialize();
    const shouldSkipValidation =
      options?.skipSpaceValidation ??
      (process.env.SKIP_SPACE_VALIDATION === 'true' || process.env.NODE_ENV === 'production');
    if (!shouldSkipValidation) {
      const spaceErrors = await documentSpaceService.validateEndToEnd();
      if (spaceErrors.length > 0) {
        throw new Error(`Failed to validate DocumentSpaceTypes:\n${spaceErrors.join('\n')}`);
      }
    }
  };

  const start = async (port = 8080, host = '0.0.0.0') => {
    await initialize();
    await server.start(port, host);
  };

  return {
    server,
    documentService,
    documentSpaceService,
    documentSchemaRegistry,
    compiledSchemaRegistry,
    templateRegistry,
    documentSpaceUiSchemaQuery: documentSpaceWiring.documentSpaceUiSchemaQuery,
    documentLogService: documentLogWiring.documentLogService,
    logSchemaRegistry: documentLogWiring.logSchemaRegistry,
    initialize,
    start,
  };
}

export const start = async (port = 8080, host = '0.0.0.0') => {
  try {
    const app = createApp({
      logger: true,
      skipSpaceValidation: process.env.SKIP_SPACE_VALIDATION === 'true' || process.env.NODE_ENV === 'production',
    });
    await app.start(port, host);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
};

if (require.main === module) {
  void start();
}
