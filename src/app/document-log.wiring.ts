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
import type { LogDiscoveryPort, LogStoragePort } from '../features/document-log/ports';
import type { CacheSession } from '../infrastructure/cache/cache-session';
import type { CacheStore } from '../infrastructure/cache/cache-store';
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
  cacheStore?: CacheStore | undefined;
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

interface UiProcessDocumentLogAdapterOptions {
  cacheStore?: CacheStore | undefined;
  cacheSession?: CacheSession | undefined;
  getDiscoveryWriteCount?: (() => number) | undefined;
}

function buildCopyLogInvalidationTags(space: {
  id: string;
  abstractStorageId: string;
}): string[] {
  const tags = new Set<string>();
  const storageId = space.abstractStorageId.trim();
  const spaceId = space.id.trim();
  if (storageId.length > 0) {
    tags.add(`space:${storageId}`);
  }
  if (spaceId.length > 0 && spaceId !== storageId) {
    tags.add(`space:${spaceId}`);
  }
  tags.add('discovery:spreadsheets');
  return Array.from(tags);
}

/**
 * Adapts `DocumentLogPort` to the narrow `UiProcessDocumentLogPort` boundary.
 */
export function createUiProcessDocumentLogAdapter(
  documentLogService: DocumentLogPort,
  options?: UiProcessDocumentLogAdapterOptions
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
      const writeCountBefore = options?.getDiscoveryWriteCount?.();
      let created = false;
      let writesStarted = false;
      try {
        const res = await documentLogService.copyLog({
          id: space.id,
          typeId: space.typeId,
          name: space.name,
          abstractStorageId: space.abstractStorageId,
        });
        created = res.created;
        if (options?.getDiscoveryWriteCount !== undefined && writeCountBefore !== undefined) {
          writesStarted = options.getDiscoveryWriteCount() > writeCountBefore;
        } else {
          writesStarted = res.created;
        }
        return {
          created: res.created,
          candidate: { id: res.candidate.id, name: res.candidate.name },
          folderPath: res.folderPath,
        };
      } catch (error) {
        if (options?.getDiscoveryWriteCount !== undefined && writeCountBefore !== undefined) {
          writesStarted = options.getDiscoveryWriteCount() > writeCountBefore;
        }
        throw error;
      } finally {
        if (options?.cacheStore && (created || writesStarted)) {
          const tags = buildCopyLogInvalidationTags(space);
          options.cacheStore.invalidateByTags(tags);
          options.cacheSession?.recordInvalidation(tags);
        }
      }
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

function wrapDiscoveryWithWriteTracker(discoveryPort: LogDiscoveryPort): {
  discoveryPort: LogDiscoveryPort;
  getWriteCount: () => number;
} {
  let writeCount = 0;
  const innerEnsureFolderPath = discoveryPort.ensureFolderPath?.bind(discoveryPort);
  const innerCopyFile = discoveryPort.copyFile?.bind(discoveryPort);

  return {
    discoveryPort: {
      ...discoveryPort,
      searchSpreadsheets: discoveryPort.searchSpreadsheets.bind(discoveryPort),
      ...(discoveryPort.getFile
        ? { getFile: discoveryPort.getFile.bind(discoveryPort) }
        : {}),
      ...(discoveryPort.resolveFolderPath
        ? { resolveFolderPath: discoveryPort.resolveFolderPath.bind(discoveryPort) }
        : {}),
      ...(innerEnsureFolderPath
        ? {
            ensureFolderPath: (rootFolderId, pathSegments) => {
              writeCount += 1;
              return innerEnsureFolderPath(rootFolderId, pathSegments);
            },
          }
        : {}),
      ...(innerCopyFile
        ? {
            copyFile: (templateFileId, options) => {
              writeCount += 1;
              return innerCopyFile(templateFileId, options);
            },
          }
        : {}),
    },
    getWriteCount: () => writeCount,
  };
}

function wrapLogStorageWithInvalidation(
  storagePort: LogStoragePort,
  cacheStore: CacheStore,
  cacheSession?: CacheSession
): LogStoragePort {
  const invalidateSpreadsheetTag = (spreadsheetId: string): void => {
    const trimmed = spreadsheetId.trim();
    if (trimmed.length === 0) {
      return;
    }
    const tags = [`log:${trimmed}`];
    cacheStore.invalidateByTags(tags);
    cacheSession?.recordInvalidation(tags);
  };

  const innerWriteRowsBatch = storagePort.writeRowsBatch?.bind(storagePort);

  return {
    ...storagePort,
    insertRow: async (request) => {
      try {
        return await storagePort.insertRow(request);
      } finally {
        invalidateSpreadsheetTag(request.target.spreadsheetId);
      }
    },
    ...(innerWriteRowsBatch
      ? {
          writeRowsBatch: async (request) => {
            try {
              return await innerWriteRowsBatch(request);
            } finally {
              invalidateSpreadsheetTag(request.target.spreadsheetId);
            }
          },
        }
      : {}),
    readRows: storagePort.readRows.bind(storagePort),
    ...(storagePort.readNamedRanges
      ? { readNamedRanges: storagePort.readNamedRanges.bind(storagePort) }
      : {}),
  };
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

  const defaultRawStorage = createSheetsStorageAdapter(defaultSheetsClient);
  const defaultStorage = options.cacheStore
    ? wrapLogStorageWithInvalidation(defaultRawStorage, options.cacheStore)
    : defaultRawStorage;

  const defaultDocumentLogService = new DocumentLogService(
    logSchemaRegistry,
    createDriveDiscoveryAdapter(defaultDriveClient),
    defaultStorage,
    templateEvaluator,
    templateParser
  );

  const documentLogService: DocumentLogPort =
    options.documentLogService ?? defaultDocumentLogService;
  const documentLogBulkAdmin: DocumentLogBulkAdminPort =
    options.documentLogBulkAdmin ?? defaultDocumentLogService;

  const discoveryWriteTrackers = new WeakMap<DocumentLogPort, () => number>();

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

    const cacheSession = options.getCacheSession?.(context);
    const rawDiscoveryPort = createDriveDiscoveryAdapter(reqDriveClient);
    const cachedDiscoveryPort = cacheSession
      ? new CachingLogDiscoveryAdapter(rawDiscoveryPort, cacheSession)
      : rawDiscoveryPort;
    const { discoveryPort, getWriteCount } = wrapDiscoveryWithWriteTracker(cachedDiscoveryPort);

    const rawStoragePort = createSheetsStorageAdapter(reqSheetsClient);
    const cachedStoragePort = cacheSession
      ? new CachingLogStorageAdapter(rawStoragePort, cacheSession)
      : rawStoragePort;
    const storagePort = options.cacheStore
      ? wrapLogStorageWithInvalidation(cachedStoragePort, options.cacheStore, cacheSession)
      : cachedStoragePort;

    const service = new DocumentLogService(
      logSchemaRegistry,
      discoveryPort,
      storagePort,
      templateEvaluator,
      templateParser,
      memoizeResolvePerInstance ? { memoizeResolvePerInstance: true } : undefined
    );
    discoveryWriteTrackers.set(service, getWriteCount);
    return service;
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
    const service = getPerRequestService(context, portOptions?.overrides);
    return createUiProcessDocumentLogAdapter(service, {
      cacheStore: options.cacheStore,
      cacheSession: options.getCacheSession?.(context),
      getDiscoveryWriteCount: discoveryWriteTrackers.get(service),
    });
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
