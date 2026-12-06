import {
  registerWorkspaceAddonRoutes,
  type WorkspaceAuthVerifierPort,
  type WorkspaceUserIdTokenVerifierPort,
  type WorkspaceUiOrchestratorPort,
} from '../infrastructure/workspace-addon/api';
import {
  GoogleJwtVerifier,
  GoogleUserIdTokenVerifier,
} from '../infrastructure/workspace-addon/jwt-verifier';
import { evaluateFormChange } from '../infrastructure/workspace-addon/json-logic-evaluator';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';
import type { CacheSession } from '../infrastructure/cache/cache-session';
import type { CacheStore } from '../infrastructure/cache/cache-store';
import type { CacheTelemetryLoggerPort } from '../infrastructure/cache/cache-telemetry';
import { createAppCacheWiring } from './cache.wiring';
import type { HttpServer } from '../infrastructure/http';
import {
  createDocumentServiceFactory,
  type InjectedDocumentService,
} from './document.wiring';
import {
  createDocumentSpaceServiceFactory,
  memoizeDocumentSpaceServiceFactory,
} from './document-space.wiring';
import type { DocumentSpaceService } from '../features/document-space/domain';
import {
  createUiProcessManagerWiring,
  resolvePickerConfig,
  type PickerConfig,
  type DocumentServiceFactory,
  type DocumentSpaceServiceFactory,
  type SchemaDrivenUiServiceFactory,
} from './ui-process-manager.wiring';
import {
  createManifestUiAdapter,
  createSchemaDrivenUiWiring,
} from './schema-driven-ui.wiring';
import type { ManifestUiAdapter } from '../features/schema-driven-ui/adapters';
import {
  createLookupOptionsWiring,
  type LookupOptionsWiring,
} from './lookup-options.wiring';
import type { ManifestAdapter, RawManifestProviderPort } from '../features/ui-process-manager';
import type { WorkspaceConfigProviderPort } from '../infrastructure/workspace-addon/config';
import type {
  ActivityHandler,
  CompiledSchemaRegistryPort,
  DocumentSchemaRegistryPort,
  TemplateRegistryPort,
  TemplateEvaluatorPort,
  AppConfigurationProviderPort,
} from '../features/document/ports';
import { createSourceParserWiring } from './source-parser.wiring';
import type {
  SourceParserPort,
  CanonicalOptionsProviderPort,
  DriveSourceContextClientPort,
} from '../features/source-parser';
import type { DocumentSpaceManifestRegistryAdapter } from '../features/document-space/adapters/document-space-manifest-registry';
import type { DocumentSpaceStoragePort } from '../features/document-space/ports';
import { GoogleDriveClient } from '../infrastructure/drive/drive-client';
import type { GoogleDocsClient } from '../infrastructure/docs';
import { GoogleGmailClient } from '../infrastructure/gmail/gmail-client';
import type { UiProcessGmailPort } from '../features/ui-process-manager';
import { HandlebarsAdapter } from '../infrastructure/template-engine/handlebars-adapter';
import type { PdfProcessor } from '../infrastructure/pdf/pdf-processor';
import type { SheetsClient } from '../infrastructure/sheets';
import type { DocumentLogPort } from '../features/document-log';
import {
  createDocumentLogWiring,
  type DocumentLogWiring,
} from './document-log.wiring';
import { wrapDocumentServiceWithInvalidation } from './document-invalidation';

export interface WorkspaceAddonWiringOptions {
  server: HttpServer;
  documentService?: InjectedDocumentService | undefined;
  createDocumentService?: DocumentServiceFactory | undefined;
  documentSpaceService?: DocumentSpaceService | undefined;
  createDocumentSpaceService?: DocumentSpaceServiceFactory | undefined;
  manifestAdapter?: ManifestUiAdapter | undefined;
  createSchemaDrivenUiService?: SchemaDrivenUiServiceFactory | undefined;
  authVerifier?: WorkspaceAuthVerifierPort | undefined;
  userIdTokenVerifier?: WorkspaceUserIdTokenVerifierPort | undefined;
  configProvider?: (WorkspaceConfigProviderPort & Partial<AppConfigurationProviderPort>) | undefined;
  driveConfigProvider?: AppConfigurationProviderPort | undefined;
  manifestProvider?: RawManifestProviderPort | undefined;
  uiOrchestrator?: WorkspaceUiOrchestratorPort | undefined;
  appBaseUrl?: string | undefined;
  compiledSchemaRegistry?: CompiledSchemaRegistryPort | undefined;
  documentSchemaRegistry?: DocumentSchemaRegistryPort | undefined;
  templateRegistry?: TemplateRegistryPort | undefined;
  templateEvaluator?: TemplateEvaluatorPort | undefined;
  driveClient?: GoogleDriveClient | undefined;
  gmailClient?: GoogleGmailClient | undefined;
  gmailPort?: UiProcessGmailPort | undefined;
  documentSpaceRegistry?: DocumentSpaceManifestRegistryAdapter | undefined;
  storageAdapter?: DocumentSpaceStoragePort | undefined;
  pdfProcessor?: PdfProcessor | undefined;
  sourceParser?: SourceParserPort | undefined;
  createSourceParser?:
    | ((
        context: WorkspaceExecutionContext,
        overrides?: { canonicalOptionsProvider?: CanonicalOptionsProviderPort | undefined }
      ) => SourceParserPort | Promise<SourceParserPort>)
    | undefined;
  driveContextClient?: DriveSourceContextClientPort | undefined;
  docsClient?: GoogleDocsClient | undefined;
  sheetsClient?: SheetsClient | undefined;
  documentLogService?: DocumentLogPort | undefined;
  documentLogWiring?: DocumentLogWiring | undefined;
  ensureDocumentLogInitialized?: (() => Promise<void>) | undefined;
  lookupOptionsWiring?: LookupOptionsWiring | undefined;
  lookupTimeoutMs?: number | undefined;
  cacheStore?: CacheStore | undefined;
  cacheTelemetryLogger?: CacheTelemetryLoggerPort | undefined;
  getCacheSession?: ((context: WorkspaceExecutionContext) => CacheSession) | undefined;
  createAdditionalActivityHandlers?:
    | ((
        context: WorkspaceExecutionContext,
        requestContext?: WorkspaceExecutionContext
      ) => readonly ActivityHandler[] | Promise<readonly ActivityHandler[]>)
    | undefined;
  pickerUrl?: string | undefined;
  pickerEnv?: string | undefined;
  pickerConfig?: PickerConfig | undefined;
}

export function createRetryableInitializer(init: () => Promise<void>): () => Promise<void> {
  let initPromise: Promise<void> | undefined;
  return async (): Promise<void> => {
    if (!initPromise) {
      initPromise = init().catch((err) => {
        initPromise = undefined;
        throw err;
      });
    }
    await initPromise;
  };
}

export interface WorkspaceAddonWiringResult {
  uiProcessManifestPort?: ManifestAdapter | undefined;
}

export function wireWorkspaceAddonRoutes(
  options: WorkspaceAddonWiringOptions
): WorkspaceAddonWiringResult {
  const pickerConfig = resolvePickerConfig({
    ...(options.pickerConfig !== undefined ? { pickerConfig: options.pickerConfig } : {}),
    ...(options.pickerUrl !== undefined ? { pickerUrl: options.pickerUrl } : {}),
    ...(options.pickerEnv !== undefined ? { pickerEnv: options.pickerEnv } : {}),
  });

  const oauthClientId = process.env.WORKSPACE_ADDON_OAUTH_CLIENT_ID?.trim() || undefined;
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.SKIP_JWT_VERIFICATION !== 'true' &&
    !oauthClientId &&
    !options.userIdTokenVerifier
  ) {
    throw new Error(
      'WORKSPACE_ADDON_OAUTH_CLIENT_ID must be configured in production when SKIP_JWT_VERIFICATION is not true.'
    );
  }

  const authVerifier: WorkspaceAuthVerifierPort = options.authVerifier ?? new GoogleJwtVerifier();
  const userIdTokenVerifier: WorkspaceUserIdTokenVerifierPort =
    options.userIdTokenVerifier ??
    new GoogleUserIdTokenVerifier({ expectedAudience: oauthClientId });

  const fallbackCacheWiring =
    !options.getCacheSession || !options.cacheStore || !options.cacheTelemetryLogger
      ? createAppCacheWiring({
          store: options.cacheStore,
          telemetryLogger: options.cacheTelemetryLogger,
        })
      : undefined;
  const cacheStore = options.cacheStore ?? fallbackCacheWiring!.store;
  const cacheTelemetryLogger =
    options.cacheTelemetryLogger ?? fallbackCacheWiring!.telemetryLogger;
  const getCacheSession = options.getCacheSession ?? fallbackCacheWiring!.getSession;

  let uiOrchestrator = options.uiOrchestrator;
  let uiProcessManifestPort: ManifestAdapter | undefined;
  if (!uiOrchestrator) {
    const manifestProvider: RawManifestProviderPort = options.manifestProvider ?? {
      getRawManifest: async () => ({}),
      readParsedSchema: async () => undefined,
    };

    const appConfigProvider: AppConfigurationProviderPort | undefined =
      options.driveConfigProvider ??
      (options.configProvider &&
      typeof (options.configProvider as AppConfigurationProviderPort).getDriveConfig === 'function'
        ? (options.configProvider as AppConfigurationProviderPort)
        : undefined);

    const gmailClient = options.gmailClient ?? new GoogleGmailClient();
    const sharedTemplateEvaluator = options.templateEvaluator ?? new HandlebarsAdapter();

    let createDocumentSpaceService = options.createDocumentSpaceService;
    if (!createDocumentSpaceService) {
      if (options.documentSpaceService) {
        createDocumentSpaceService = () => options.documentSpaceService!;
      } else if (options.documentSpaceRegistry) {
        createDocumentSpaceService = createDocumentSpaceServiceFactory({
          documentSpaceRegistry: options.documentSpaceRegistry,
          configProvider: appConfigProvider,
          driveClient: options.driveClient,
          storageAdapter: options.storageAdapter,
          getCacheSession,
        });
      }
    }

    if (createDocumentSpaceService) {
      createDocumentSpaceService = memoizeDocumentSpaceServiceFactory(createDocumentSpaceService);
    }

    const resolvedDocumentLogWiring =
      options.documentLogWiring ??
      (options.manifestProvider || options.sheetsClient || options.documentLogService
        ? createDocumentLogWiring({
            manifestProvider,
            configProvider: appConfigProvider,
            driveClient: options.driveClient,
            sheetsClient: options.sheetsClient,
            templateEvaluator: sharedTemplateEvaluator,
            documentLogService: options.documentLogService,
            cacheStore,
            getCacheSession,
          })
        : undefined);

    const ensureLogRegistryInitialized =
      options.ensureDocumentLogInitialized ??
      (resolvedDocumentLogWiring
        ? createRetryableInitializer(() => resolvedDocumentLogWiring.logSchemaRegistry.initialize())
        : undefined);

    const lookupOptionsWiring =
      options.lookupOptionsWiring ??
      createLookupOptionsWiring({
        manifestProvider: options.manifestProvider,
        documentSchemaRegistry: options.documentSchemaRegistry,
        driveClient: options.driveClient,
        configProvider: appConfigProvider,
        ...(options.lookupTimeoutMs !== undefined ? { timeoutMs: options.lookupTimeoutMs } : {}),
        ...(resolvedDocumentLogWiring
          ? {
              getDocumentLogService: (ctx) => resolvedDocumentLogWiring.getPerRequestService(ctx),
              ensureDocumentLogInitialized: ensureLogRegistryInitialized,
            }
          : {}),
        ...(createDocumentSpaceService
          ? { getDocumentSpaceService: (ctx) => createDocumentSpaceService!(ctx) }
          : options.documentSpaceService
            ? { getDocumentSpaceService: () => options.documentSpaceService! }
            : {}),
        getCacheSession,
      });

    let createAdditionalActivityHandlers = options.createAdditionalActivityHandlers;
    if (createAdditionalActivityHandlers && ensureLogRegistryInitialized) {
      const providedHandlers = createAdditionalActivityHandlers;
      createAdditionalActivityHandlers = async (
        context: WorkspaceExecutionContext,
        requestContext?: WorkspaceExecutionContext
      ) => {
        await ensureLogRegistryInitialized();
        return providedHandlers(context, requestContext);
      };
    } else if (
      !createAdditionalActivityHandlers &&
      resolvedDocumentLogWiring &&
      ensureLogRegistryInitialized
    ) {
      createAdditionalActivityHandlers = async (
        context: WorkspaceExecutionContext,
        requestContext?: WorkspaceExecutionContext
      ) => {
        await ensureLogRegistryInitialized();
        const effectiveCtx = requestContext ?? context;
        const sharedLookup = lookupOptionsWiring.getPerRequestLookupOptions(effectiveCtx);
        return [
          resolvedDocumentLogWiring.createPerRequestActivityHandler(effectiveCtx, {
            ...(context.selectedLogId !== undefined ? { selectedLogId: context.selectedLogId } : {}),
            onWriteLogSuccess: () => sharedLookup.invalidate(),
          }),
        ];
      };
    }

    let createDocumentService = options.createDocumentService;
    if (createDocumentService) {
      const rawCreateDocumentService = createDocumentService;
      createDocumentService = async (
        context: WorkspaceExecutionContext,
        requestContext?: WorkspaceExecutionContext
      ) => {
        const service = await rawCreateDocumentService(context, requestContext);
        return wrapDocumentServiceWithInvalidation(service, {
          cacheStore,
          session: getCacheSession(requestContext ?? context),
        });
      };
    } else if (options.documentService) {
      const injectedService = options.documentService;
      createDocumentService = (
        context: WorkspaceExecutionContext,
        requestContext?: WorkspaceExecutionContext
      ) =>
        wrapDocumentServiceWithInvalidation(injectedService, {
          cacheStore,
          session: getCacheSession(requestContext ?? context),
        });
    } else if (options.documentSchemaRegistry && options.compiledSchemaRegistry) {
      createDocumentService = createDocumentServiceFactory({
        manifestProvider,
        documentSchemaRegistry: options.documentSchemaRegistry,
        templateEvaluator: sharedTemplateEvaluator,
        compiledSchemaRegistry: options.compiledSchemaRegistry,
        ...(options.templateRegistry !== undefined
          ? { templateRegistry: options.templateRegistry }
          : {}),
        configProvider: appConfigProvider,
        driveClient: options.driveClient,
        gmailClient,
        pdfProcessor: options.pdfProcessor,
        getDynamicValidator: (requestContext) =>
          lookupOptionsWiring.createDynamicValidator(requestContext),
        getOptionTablePort: (requestContext) =>
          lookupOptionsWiring.createOptionTableResolver(requestContext),
        ...(createDocumentSpaceService
          ? { getDocumentSpaceService: (ctx) => createDocumentSpaceService!(ctx) }
          : options.documentSpaceService
            ? { getDocumentSpaceService: () => options.documentSpaceService! }
            : {}),
        ...(options.lookupTimeoutMs !== undefined
          ? { lookupTimeoutMs: options.lookupTimeoutMs }
          : {}),
        cacheStore,
        getCacheSession,
        ...(createAdditionalActivityHandlers !== undefined
          ? { createAdditionalActivityHandlers }
          : {}),
      });
    }

    const documentSpaceService: DocumentSpaceService | undefined =
      options.documentSpaceService ??
      (!createDocumentSpaceService
        ? ({
            getAllTypes: () => [],
            getCollection: async () => ({ spaces: [] }),
          } as unknown as DocumentSpaceService)
        : undefined);

    const createDocumentLogPort =
      resolvedDocumentLogWiring && ensureLogRegistryInitialized
        ? (context: WorkspaceExecutionContext) =>
            resolvedDocumentLogWiring.createUiProcessDocumentLogPort(context, {
              ensureInitialized: ensureLogRegistryInitialized,
            })
        : undefined;

    const getUiContextQueryAdapter =
      resolvedDocumentLogWiring && ensureLogRegistryInitialized
        ? (context: WorkspaceExecutionContext) =>
            resolvedDocumentLogWiring.createUiContextQueryPort(context, {
              getDocumentSpaceService: () =>
                createDocumentSpaceService
                  ? createDocumentSpaceService(context)
                  : documentSpaceService!,
              ensureInitialized: ensureLogRegistryInitialized,
            })
        : undefined;

    const manifestAdapter = options.manifestAdapter ?? createManifestUiAdapter(manifestProvider);

    let createSchemaDrivenUiService = options.createSchemaDrivenUiService;
    if (!createSchemaDrivenUiService) {
      createSchemaDrivenUiService = (context: WorkspaceExecutionContext) => {
        const optionsFetcher = lookupOptionsWiring.createOptionsFetcher(context);
        const uiContextQuery = getUiContextQueryAdapter
          ? getUiContextQueryAdapter(context)
          : undefined;
        return createSchemaDrivenUiWiring({
          manifestProvider,
          manifestAdapter,
          optionsFetcher,
          templateEvaluator: sharedTemplateEvaluator,
          ...(uiContextQuery !== undefined ? { uiContextQuery } : {}),
        }).schemaDrivenUiService;
      };
    }

    let sourceParser = options.sourceParser;
    const rawCreateSourceParser = options.createSourceParser;
    let createSourceParser:
      | ((context: WorkspaceExecutionContext) => SourceParserPort | Promise<SourceParserPort>)
      | undefined;

    if (!sourceParser && !rawCreateSourceParser) {
      const spaceTypesProvider =
        options.documentSpaceService ??
        options.documentSpaceRegistry ?? {
          getAllTypes: () => [],
        };
      const sourceParserWiring = createSourceParserWiring({
        spaceTypesProvider,
        manifestProvider,
        driveClient: options.driveClient,
        driveContextClient: options.driveContextClient,
        configProvider: appConfigProvider,
        workspaceConfigProvider: options.configProvider,
        ...(options.pdfProcessor !== undefined ? { pdfProcessor: options.pdfProcessor } : {}),
        ...(options.docsClient !== undefined ? { docsClient: options.docsClient } : {}),
        getCacheSession,
        templateEvaluator: sharedTemplateEvaluator,
        getCanonicalOptionsProvider: (ctx) =>
          lookupOptionsWiring.createCanonicalOptionsProvider(ctx),
      });
      sourceParser = sourceParserWiring.sourceParser;
      const ensureParseRegistryInitialized = createRetryableInitializer(() =>
        sourceParserWiring.parseSchemaRegistry.initialize()
      );
      createSourceParser = async (context: WorkspaceExecutionContext) => {
        await ensureParseRegistryInitialized();
        const canonicalOptionsProvider =
          lookupOptionsWiring.createCanonicalOptionsProvider(context);
        return sourceParserWiring.createSourceParser(context, { canonicalOptionsProvider });
      };
    } else if (rawCreateSourceParser) {
      createSourceParser = (context: WorkspaceExecutionContext) => {
        const canonicalOptionsProvider =
          lookupOptionsWiring.createCanonicalOptionsProvider(context);
        return rawCreateSourceParser(context, { canonicalOptionsProvider });
      };
    }

    const uiProcessWiring = createUiProcessManagerWiring({
      configProvider: options.configProvider,
      documentSpaceService,
      createDocumentSpaceService,
      manifestProvider,
      documentService: options.documentService,
      createDocumentService,
      ...(options.compiledSchemaRegistry !== undefined ? { compiledSchemaRegistry: options.compiledSchemaRegistry } : {}),
      ...(options.documentSchemaRegistry !== undefined ? { documentSchemaRegistry: options.documentSchemaRegistry } : {}),
      ...(createSchemaDrivenUiService !== undefined ? { createSchemaDrivenUiService } : {}),
      ...(createDocumentLogPort !== undefined ? { createDocumentLogPort } : {}),
      ...(options.driveClient !== undefined ? { driveClient: options.driveClient } : {}),
      gmailClient,
      getCacheSession,
      ...(options.gmailPort !== undefined ? { gmailPort: options.gmailPort } : {}),
      ...(options.pdfProcessor !== undefined ? { pdfProcessor: options.pdfProcessor } : {}),
      ...(sourceParser !== undefined ? { sourceParser } : {}),
      ...(createSourceParser !== undefined ? { createSourceParser } : {}),
      createLockedFieldsResolver: (ctx) => lookupOptionsWiring.createLockedFieldsResolver(ctx),
      getLookupOptionsInvalidator: (ctx) => lookupOptionsWiring.getPerRequestLookupOptions(ctx),
      evaluateFormChange,
      templateEvaluator: sharedTemplateEvaluator,
      ...(pickerConfig !== undefined ? { pickerConfig } : {}),
    });
    uiOrchestrator = uiProcessWiring.requestScopedWrapper;
    uiProcessManifestPort = uiProcessWiring.manifestPort;
  }

  const innerOrchestrator = uiOrchestrator!;
  const telemetryWrappedOrchestrator: WorkspaceUiOrchestratorPort = {
    processUiEvent: async (context: WorkspaceExecutionContext) => {
      const startedAt = performance.now();
      const session = getCacheSession(context);
      try {
        return await innerOrchestrator.processUiEvent(context);
      } finally {
        const turnDurationMs = Math.max(
          0,
          Math.round((performance.now() - startedAt) * 100) / 100
        );
        const summary = session.getSummary();
        const storeStats = cacheStore.getStats();
        cacheTelemetryLogger.logTurnSummary({
          traceHeader: context.traceId,
          endpoint: context.endpoint ?? 'unknown',
          actionName: context.actionName,
          turnDurationMs,
          cacheMode: summary.cacheMode,
          namespaces: summary.namespaces,
          invalidatedTagPrefixes: summary.invalidatedTagPrefixes,
          invalidatedTagsCount: summary.invalidatedTagsCount,
          store: {
            entries: storeStats.entries,
            bytes: storeStats.bytes,
            evictionsDelta: storeStats.evictionsDelta,
          },
        });
      }
    },
  };

  registerWorkspaceAddonRoutes(options.server, {
    authVerifier,
    userIdTokenVerifier,
    uiOrchestrator: telemetryWrappedOrchestrator,
    appBaseUrl: options.appBaseUrl,
  });

  return {
    uiProcessManifestPort,
  };
}



