import { OAuth2Client } from 'google-auth-library';
import {
  DocumentLogService,
  LogSchemaRegistryAdapter,
  type DocumentLogBulkAdminPort,
  type DocumentLogPort,
  type LogSchemaRegistryPort,
  type LogTemplateEvaluatorPort,
  type LogTemplateParserPort,
  type RawManifestProviderPort,
} from '../features/document-log';
import type { ActivityHandler, AppConfigurationProviderPort } from '../features/document/ports';
import {
  DocumentLogActivityHandler,
  type DocumentLogActivityHandlerOptions,
} from './document-log-activity-handler';
import { GoogleDriveClient } from '../infrastructure/drive/drive-client';
import {
  GoogleSheetsClient,
  type SheetsClient,
  type SheetsConfigProvider,
} from '../infrastructure/sheets';
import { HandlebarsAdapter } from '../infrastructure/template-engine/handlebars-adapter';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';
import type { CacheSession } from '../infrastructure/cache/cache-session';
import type { UiProcessDocumentLogPort } from '../features/ui-process-manager';
import type { UiContextQueryPort } from '../features/schema-driven-ui/ports';
import type { DocumentSpaceService } from '../features/document-space/domain';
import { UiContextQueryAdapter } from './ui-context-query.adapter';
import { createDriveDiscoveryAdapter } from '../features/document-log/adapters/google-drive-discovery.adapter';
import { CachingLogDiscoveryAdapter } from '../features/document-log/adapters/caching-log-discovery.adapter';
import { createSheetsStorageAdapter } from '../features/document-log/adapters/google-sheets-storage.adapter';
import { CachingLogStorageAdapter } from '../features/document-log/adapters/caching-log-storage.adapter';

export interface DocumentLogServiceRequestOverrides {
  driveClient?: GoogleDriveClient | undefined;
  sheetsClient?: SheetsClient | undefined;
  documentLogService?: DocumentLogPort | undefined;
  selectedLogId?: string | undefined;
  onWriteLogSuccess?: ((spaceId?: string) => void) | undefined;
}

export type DocumentLogServiceFactory = (
  context: WorkspaceExecutionContext,
  overrides?: DocumentLogServiceRequestOverrides
) => DocumentLogPort;

export type DocumentLogActivityHandlerFactory = (
  context: WorkspaceExecutionContext,
  overrides?: DocumentLogServiceRequestOverrides
) => ActivityHandler;

export interface DocumentLogWiringOptions {
  manifestProvider?: RawManifestProviderPort | undefined;
  logSchemaRegistry?: LogSchemaRegistryPort | undefined;
  driveClient?: GoogleDriveClient | undefined;
  sheetsClient?: SheetsClient | undefined;
  configProvider?:
    | (Partial<AppConfigurationProviderPort> & Partial<SheetsConfigProvider>)
    | undefined;
  templateParser?: LogTemplateParserPort | undefined;
  templateEvaluator?: unknown;
  documentLogService?: DocumentLogPort | undefined;
  documentLogBulkAdmin?: DocumentLogBulkAdminPort | undefined;
  getCacheSession?: ((context: WorkspaceExecutionContext) => CacheSession) | undefined;
}

export interface DocumentLogWiring {
  logSchemaRegistry: LogSchemaRegistryPort;
  documentLogService: DocumentLogPort;
  documentLogBulkAdmin: DocumentLogBulkAdminPort;
  createDocumentLogService: DocumentLogServiceFactory;
  getPerRequestService: (
    context: WorkspaceExecutionContext,
    overrides?: DocumentLogServiceRequestOverrides
  ) => DocumentLogPort;
  createActivityHandler: (options?: DocumentLogActivityHandlerOptions) => ActivityHandler;
  createPerRequestActivityHandler: DocumentLogActivityHandlerFactory;
  createUiProcessDocumentLogPort: (
    context: WorkspaceExecutionContext,
    options?: {
      ensureInitialized?: (() => Promise<void>) | undefined;
      overrides?: DocumentLogServiceRequestOverrides | undefined;
    }
  ) => Promise<UiProcessDocumentLogPort>;
  createUiContextQueryPort: (
    context: WorkspaceExecutionContext,
    options: {
      getDocumentSpaceService: () => Promise<DocumentSpaceService> | DocumentSpaceService;
      ensureInitialized?: (() => Promise<void>) | undefined;
      overrides?: DocumentLogServiceRequestOverrides | undefined;
    }
  ) => UiContextQueryPort;
}

/**
 * Adapts `DocumentLogPort` to the narrow `UiProcessDocumentLogPort` boundary.
 */
export function createUiProcessDocumentLogAdapter(
  documentLogService: DocumentLogPort
): UiProcessDocumentLogPort {
  return {
    requiresDocumentLog: (documentTypeKey) =>
      documentLogService.requiresDocumentLog(documentTypeKey),
    resolveLog: async (space) => {
      const res = await documentLogService.resolveLog({
        id: space.id,
        typeId: space.typeId,
        name: space.name,
        abstractStorageId: space.abstractStorageId,
      });
      if (res.status === 'missing') {
        return { status: 'missing', expectedFolderPath: res.expectedFolderPath };
      }
      if (res.status === 'resolved') {
        return {
          status: 'resolved',
          candidate: { id: res.candidate.id, name: res.candidate.name },
        };
      }
      return {
        status: 'ambiguous',
        candidates: res.candidates.map((c) => ({ id: c.id, name: c.name })),
      };
    },
    copyLog: async (space) => {
      const res = await documentLogService.copyLog({
        id: space.id,
        typeId: space.typeId,
        name: space.name,
        abstractStorageId: space.abstractStorageId,
      });
      return {
        created: res.created,
        candidate: { id: res.candidate.id, name: res.candidate.name },
        folderPath: res.folderPath,
      };
    },
  };
}

function createOAuth2Client(oauthCred: string): OAuth2Client {
  const oauth2Client = new OAuth2Client();
  oauth2Client.setCredentials({ access_token: oauthCred });
  return oauth2Client;
}

function resolveTemplateParser(candidate: unknown): LogTemplateParserPort | undefined {
  if (
    candidate !== null &&
    candidate !== undefined &&
    typeof (candidate as { parseMustacheTemplate?: unknown }).parseMustacheTemplate === 'function'
  ) {
    return candidate as LogTemplateParserPort;
  }
  return undefined;
}

function resolveTemplateEvaluator(candidate: unknown): LogTemplateEvaluatorPort | undefined {
  if (
    candidate !== null &&
    candidate !== undefined &&
    typeof (candidate as { evaluate?: unknown }).evaluate === 'function'
  ) {
    return candidate as LogTemplateEvaluatorPort;
  }
  return undefined;
}

/**
 * Per-feature composition root for `DocumentLog` (`LogSchemaRegistryAdapter`,
 * thin Drive/Sheets adapters, default `DocumentLogService`, and per-request factory).
 */
export function createDocumentLogWiring(
  options: DocumentLogWiringOptions = {}
): DocumentLogWiring {
  let fallbackHandlebars: HandlebarsAdapter | undefined;
  const getFallbackHandlebars = (): HandlebarsAdapter => {
    fallbackHandlebars ??= new HandlebarsAdapter();
    return fallbackHandlebars;
  };
  const templateParser =
    options.templateParser ??
    resolveTemplateParser(options.templateEvaluator) ??
    getFallbackHandlebars();
  const templateEvaluator =
    resolveTemplateEvaluator(options.templateEvaluator) ?? getFallbackHandlebars();

  const logSchemaRegistry: LogSchemaRegistryPort =
    options.logSchemaRegistry ??
    new LogSchemaRegistryAdapter(options.manifestProvider, templateParser);

  const driveConfigProvider: AppConfigurationProviderPort | undefined =
    options.configProvider && typeof options.configProvider.getDriveConfig === 'function'
      ? (options.configProvider as AppConfigurationProviderPort)
      : undefined;

  const sheetsConfigProvider: SheetsConfigProvider | undefined =
    options.configProvider && typeof options.configProvider.getSheetsConfig === 'function'
      ? (options.configProvider as SheetsConfigProvider)
      : undefined;

  const defaultDriveClient =
    options.driveClient ?? new GoogleDriveClient({ configProvider: driveConfigProvider });
  const defaultSheetsClient =
    options.sheetsClient ?? new GoogleSheetsClient({ configProvider: sheetsConfigProvider });

  const defaultDocumentLogService = new DocumentLogService(
    logSchemaRegistry,
    createDriveDiscoveryAdapter(defaultDriveClient),
    createSheetsStorageAdapter(defaultSheetsClient),
    templateEvaluator,
    templateParser
  );

  const documentLogService: DocumentLogPort =
    options.documentLogService ?? defaultDocumentLogService;
  const documentLogBulkAdmin: DocumentLogBulkAdminPort =
    options.documentLogBulkAdmin ?? defaultDocumentLogService;

  const buildDocumentLogService = (
    context: WorkspaceExecutionContext,
    overrides?: DocumentLogServiceRequestOverrides,
    memoizeResolvePerInstance = false
  ): DocumentLogPort => {
    if (overrides?.documentLogService) {
      return overrides.documentLogService;
    }
    if (options.documentLogService) {
      return options.documentLogService;
    }

    const rawCredential = context.userOAuthToken ?? context.gmail?.accessToken;
    const requestAuth = rawCredential ? createOAuth2Client(rawCredential) : undefined;

    const reqDriveClient =
      overrides?.driveClient ??
      (requestAuth
        ? new GoogleDriveClient({ auth: requestAuth, configProvider: driveConfigProvider })
        : defaultDriveClient);

    const reqSheetsClient =
      overrides?.sheetsClient ??
      options.sheetsClient ??
      (requestAuth
        ? new GoogleSheetsClient({ auth: requestAuth, configProvider: sheetsConfigProvider })
        : defaultSheetsClient);

    const rawDiscoveryPort = createDriveDiscoveryAdapter(reqDriveClient);
    const discoveryPort = options.getCacheSession
      ? new CachingLogDiscoveryAdapter(rawDiscoveryPort, options.getCacheSession(context))
      : rawDiscoveryPort;

    const rawStoragePort = createSheetsStorageAdapter(reqSheetsClient);
    const storagePort = options.getCacheSession
      ? new CachingLogStorageAdapter(rawStoragePort, options.getCacheSession(context))
      : rawStoragePort;

    return new DocumentLogService(
      logSchemaRegistry,
      discoveryPort,
      storagePort,
      templateEvaluator,
      templateParser,
      memoizeResolvePerInstance ? { memoizeResolvePerInstance: true } : undefined
    );
  };

  const createDocumentLogService: DocumentLogServiceFactory = (
    context: WorkspaceExecutionContext,
    overrides?: DocumentLogServiceRequestOverrides
  ): DocumentLogPort => buildDocumentLogService(context, overrides, false);

  const createActivityHandler = (
    handlerOptions?: DocumentLogActivityHandlerOptions
  ): ActivityHandler => new DocumentLogActivityHandler(documentLogService, handlerOptions);

  const perRequestServices = new WeakMap<WorkspaceExecutionContext, DocumentLogPort>();
  const perRequestUiContextAdapters = new WeakMap<WorkspaceExecutionContext, UiContextQueryPort>();

  const getPerRequestService = (
    context: WorkspaceExecutionContext,
    overrides?: DocumentLogServiceRequestOverrides
  ): DocumentLogPort => {
    const hasServiceOverrides =
      overrides?.documentLogService !== undefined ||
      overrides?.driveClient !== undefined ||
      overrides?.sheetsClient !== undefined;
    if (hasServiceOverrides) {
      return buildDocumentLogService(context, overrides, true);
    }
    let service = perRequestServices.get(context);
    if (!service) {
      service = buildDocumentLogService(context, undefined, true);
      perRequestServices.set(context, service);
    }
    return service;
  };

  const createPerRequestActivityHandler: DocumentLogActivityHandlerFactory = (
    context: WorkspaceExecutionContext,
    overrides?: DocumentLogServiceRequestOverrides
  ): ActivityHandler => {
    const effectiveSelectedLogId = overrides?.selectedLogId ?? context.selectedLogId;
    return new DocumentLogActivityHandler(getPerRequestService(context, overrides), {
      ...(effectiveSelectedLogId !== undefined ? { selectedLogId: effectiveSelectedLogId } : {}),
      ...(overrides?.onWriteLogSuccess !== undefined
        ? { onWriteLogSuccess: overrides.onWriteLogSuccess }
        : {}),
    });
  };

  const createUiProcessDocumentLogPort: DocumentLogWiring['createUiProcessDocumentLogPort'] = async (
    context,
    portOptions
  ) => {
    if (portOptions?.ensureInitialized) {
      await portOptions.ensureInitialized();
    }
    return createUiProcessDocumentLogAdapter(getPerRequestService(context, portOptions?.overrides));
  };

  const buildUiContextQueryAdapter = (
    context: WorkspaceExecutionContext,
    portOptions: Parameters<DocumentLogWiring['createUiContextQueryPort']>[1]
  ): UiContextQueryPort =>
    new UiContextQueryAdapter({
      documentLogService: getPerRequestService(context, portOptions.overrides),
      getDocumentSpaceService: portOptions.getDocumentSpaceService,
      ...(portOptions.ensureInitialized !== undefined
        ? { ensureInitialized: portOptions.ensureInitialized }
        : {}),
    });

  const createUiContextQueryPort: DocumentLogWiring['createUiContextQueryPort'] = (
    context,
    portOptions
  ) => {
    if (portOptions.overrides !== undefined) {
      return buildUiContextQueryAdapter(context, portOptions);
    }
    let adapter = perRequestUiContextAdapters.get(context);
    if (!adapter) {
      adapter = buildUiContextQueryAdapter(context, portOptions);
      perRequestUiContextAdapters.set(context, adapter);
    }
    return adapter;
  };

  return {
    logSchemaRegistry,
    documentLogService,
    documentLogBulkAdmin,
    createDocumentLogService,
    getPerRequestService,
    createActivityHandler,
    createPerRequestActivityHandler,
    createUiProcessDocumentLogPort,
    createUiContextQueryPort,
  };
}
