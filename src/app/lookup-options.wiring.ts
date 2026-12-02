import {
  DriveOptionSourceAdapter,
  LookupOptionsService,
  ManifestLookupSchemaAdapter,
  type DeepReadonly,
  type DocumentLogOptionSourcePort,
  type DriveFolderListClient,
  type DriveOptionSourcePort,
  type LookupDocumentSchema,
  type LookupManifestPort,
  type LookupOptionsPort,
  type LookupSpaceContext,
  type RawLookupManifestProviderPort,
} from '../features/lookup-options';
import { CachingDriveOptionSourceAdapter } from '../features/lookup-options/adapters/caching-drive-option-source.adapter';
import type { CacheSession } from '../infrastructure/cache/cache-session';
import { deepFreeze } from '../infrastructure/validation/json-schema';
import {
  DocumentLogConfigurationError,
  type DocumentLogPort,
} from '../features/document-log';
import type { DocumentSpaceService } from '../features/document-space/domain';
import type {
  DocumentDynamicValidationPort,
  DocumentOptionTablePort,
  DocumentOptionTableResolution,
  DocumentSchemaRegistryPort,
  DynamicValidationResult,
} from '../features/document/ports';
import type {
  DynamicOptionResolution,
  OptionsFetcherPort,
} from '../features/schema-driven-ui/ports';
import type { CanonicalOptionsProviderPort } from '../features/source-parser/ports';
import type { UiProcessLockedFieldsPort } from '../features/ui-process-manager/ports';
import type { AppConfigurationProviderPort } from '../features/document/ports';
import { GoogleDriveClient } from '../infrastructure/drive/drive-client';
import { throwIfAborted } from '../infrastructure/google/retry';
import type { WorkspaceExecutionContext } from '../infrastructure/workspace-addon/context';

export type SpaceLookupResolver = (
  spaceId: string,
  formData?: Readonly<Record<string, unknown>>,
  signal?: AbortSignal
) => Promise<LookupSpaceContext | undefined>;

export interface LookupOptionsWiringOptions {
  manifestPort?: LookupManifestPort | undefined;
  manifestProvider?: RawLookupManifestProviderPort | undefined;
  documentSchemaRegistry?: DocumentSchemaRegistryPort | undefined;
  driveClient?: DriveFolderListClient | undefined;
  configProvider?: AppConfigurationProviderPort | undefined;
  documentLogService?: DocumentLogPort | undefined;
  getDocumentLogService?: ((context: WorkspaceExecutionContext) => DocumentLogPort) | undefined;
  ensureDocumentLogInitialized?: (() => Promise<void>) | undefined;
  getDocumentSpaceService?:
    | ((context: WorkspaceExecutionContext) => Promise<DocumentSpaceService> | DocumentSpaceService)
    | undefined;
  getCacheSession?: ((context: WorkspaceExecutionContext) => CacheSession) | undefined;
  timeoutMs?: number | undefined;
  lookupTimeoutMs?: number | undefined;
}

export interface LookupOptionsWiring {
  manifestPort: LookupManifestPort;
  createLookupOptions(context?: WorkspaceExecutionContext): LookupOptionsPort;
  getPerRequestLookupOptions(context: WorkspaceExecutionContext): LookupOptionsPort;
  createOptionsFetcher(context: WorkspaceExecutionContext): OptionsFetcherPort;
  createDynamicValidator(context: WorkspaceExecutionContext): DocumentDynamicValidationPort;
  createOptionTableResolver(context: WorkspaceExecutionContext): DocumentOptionTablePort;
  createCanonicalOptionsProvider(context: WorkspaceExecutionContext): CanonicalOptionsProviderPort;
  createLockedFieldsResolver(context: WorkspaceExecutionContext): UiProcessLockedFieldsPort;
}

function createLookupManifestPortFromRegistry(
  registry: DocumentSchemaRegistryPort
): LookupManifestPort {
  let cachedSchemasPromise: Promise<Map<string, DeepReadonly<LookupDocumentSchema>>> | undefined;
  const loadSchemas = (): Promise<Map<string, DeepReadonly<LookupDocumentSchema>>> => {
    if (!cachedSchemasPromise) {
      cachedSchemasPromise = registry
        .loadAll()
        .then((docTypes) => {
          const map = new Map<string, DeepReadonly<LookupDocumentSchema>>();
          for (const docType of docTypes) {
            const schema: LookupDocumentSchema = {
              fields: docType.documentSchema.fields.map((f) => ({
                key: f.key,
                ...(f.options !== undefined ? { options: { ...f.options } } : {}),
                ...(f.linkedField !== undefined ? { linkedField: { ...f.linkedField } } : {}),
              })),
              ...(docType.documentSchema.options !== undefined
                ? { options: structuredClone(docType.documentSchema.options) as LookupDocumentSchema['options'] }
                : {}),
              ...(docType.documentSchema.optionSources !== undefined
                ? {
                    optionSources: structuredClone(
                      docType.documentSchema.optionSources
                    ) as LookupDocumentSchema['optionSources'],
                  }
                : {}),
            };
            map.set(docType.key, deepFreeze(schema));
          }
          return map;
        })
        .catch((error) => {
          cachedSchemasPromise = undefined;
          throw error;
        });
    }
    return cachedSchemasPromise;
  };
  return {
    initialize: async () => {
      await loadSchemas();
    },
    getDocumentSchema: async (documentTypeKey: string) => {
      const map = await loadSchemas();
      return map.get(documentTypeKey);
    },
  };
}

function createEmptyManifestPort(): LookupManifestPort {
  return {
    initialize: async () => {},
    getDocumentSchema: async () => undefined,
  };
}

function createLookupManifestPort(options: {
  manifestPort?: LookupManifestPort | undefined;
  manifestProvider?: RawLookupManifestProviderPort | undefined;
  documentSchemaRegistry?: DocumentSchemaRegistryPort | undefined;
}): LookupManifestPort {
  if (options.manifestPort) {
    return options.manifestPort;
  }
  if (options.manifestProvider) {
    return new ManifestLookupSchemaAdapter(options.manifestProvider);
  }
  if (options.documentSchemaRegistry) {
    return createLookupManifestPortFromRegistry(options.documentSchemaRegistry);
  }
  return createEmptyManifestPort();
}

function createDocumentLogOptionSourceAdapter(
  getDocumentLogService: () => DocumentLogPort,
  ensureInitialized?: () => Promise<void>,
  resolveSpace?: SpaceLookupResolver
): DocumentLogOptionSourcePort {
  return {
    readOptionTables: async (params) => {
      try {
        throwIfAborted(params.signal);
        if (ensureInitialized) {
          await ensureInitialized();
        }
        throwIfAborted(params.signal);
        let resolvedSpace = params.space;
        if (
          resolvedSpace &&
          (!resolvedSpace.typeId || !resolvedSpace.name) &&
          resolveSpace
        ) {
          const lookedUp = await resolveSpace(resolvedSpace.id, undefined, params.signal);
          if (lookedUp) {
            resolvedSpace = lookedUp;
          }
        }
        throwIfAborted(params.signal);
        const service = getDocumentLogService();
        if (!service.readOptionTables) {
          return {
            status: 'config_error',
            errorMessage: 'DocumentLogPort.readOptionTables is not implemented.',
            tables: {},
          };
        }
        const readRequest = {
          documentTypeKey: params.documentTypeKey,
          ...(resolvedSpace !== undefined ? { space: resolvedSpace } : {}),
          ...(params.selectedLogId !== undefined ? { selectedLogId: params.selectedLogId } : {}),
          ...(params.sourceKeys !== undefined ? { sourceKeys: [...params.sourceKeys] } : {}),
        };
        return params.signal !== undefined
          ? await service.readOptionTables(readRequest, { signal: params.signal })
          : await service.readOptionTables(readRequest);
      } catch (error) {
        if (error instanceof DocumentLogConfigurationError) {
          return {
            status: 'config_error',
            errorMessage: error.message,
            tables: {},
          };
        }
        throw error;
      }
    },
  };
}

function createSpaceLookupResolver(
  getSpaceService?: () => Promise<DocumentSpaceService> | DocumentSpaceService
): SpaceLookupResolver | undefined {
  if (!getSpaceService) {
    return undefined;
  }
  return async (
    spaceId: string,
    formData?: Readonly<Record<string, unknown>>,
    signal?: AbortSignal
  ) => {
    throwIfAborted(signal);
    const trimmed = spaceId.trim();
    if (!trimmed) {
      return undefined;
    }
    const spaceService = await getSpaceService();
    throwIfAborted(signal);
    const allTypes = spaceService.getAllTypes();
    const rawPreferredType = formData?.SelectDocumentSpaceType;
    const preferredTypeId =
      typeof rawPreferredType === 'string' && rawPreferredType.trim().length > 0
        ? rawPreferredType.trim()
        : undefined;

    const orderedTypeIds: string[] = [];
    if (preferredTypeId && allTypes.some((t) => t.id === preferredTypeId)) {
      orderedTypeIds.push(preferredTypeId);
    }
    for (const spaceType of allTypes) {
      if (spaceType.id !== preferredTypeId) {
        orderedTypeIds.push(spaceType.id);
      }
    }

    for (const typeId of orderedTypeIds) {
      throwIfAborted(signal);
      try {
        const collection = await spaceService.getCollection(typeId);
        throwIfAborted(signal);
        const found = collection.spaces.find(
          (s) => s.id === trimmed || s.abstractStorageId === trimmed
        );
        if (found) {
          return {
            id: found.id,
            typeId: found.typeId,
            name: found.name,
            abstractStorageId: found.abstractStorageId,
          };
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        // Ignore unrelated space collection errors
      }
    }

    return undefined;
  };
}

async function resolveLookupSpace(
  rawSpaceId: string | undefined,
  explicitSpace: LookupSpaceContext | undefined,
  formData: Readonly<Record<string, unknown>> | undefined,
  resolveSpace?: SpaceLookupResolver
): Promise<LookupSpaceContext | undefined> {
  if (explicitSpace) {
    return explicitSpace;
  }
  const trimmedSpace = rawSpaceId?.trim();
  if (!trimmedSpace) {
    return undefined;
  }
  if (resolveSpace) {
    const resolved = await resolveSpace(trimmedSpace, formData);
    if (resolved) {
      return resolved;
    }
  }
  return { id: trimmedSpace, abstractStorageId: trimmedSpace };
}

export function createOptionsFetcherAdapter(
  lookupOptions: LookupOptionsPort,
  resolveSpace?: SpaceLookupResolver
): OptionsFetcherPort {
  return {
    fetchOptions: async (queries, context) => {
      const results: Record<string, DynamicOptionResolution> = {};
      if (!context.documentTypeKey) {
        for (const query of queries) {
          results[query.sourceKey] = { status: 'empty', items: [] };
        }
        return results;
      }

      const space = await resolveLookupSpace(
        context.spaceId,
        undefined,
        context.formData,
        resolveSpace
      );
      const rawSelectedLog =
        context.selectedLogId ??
        (typeof context.formData?.SelectDocumentLog === 'string'
          ? context.formData.SelectDocumentLog
          : undefined);
      const trimmedLogId =
        typeof rawSelectedLog === 'string' && rawSelectedLog.trim().length > 0
          ? rawSelectedLog.trim()
          : undefined;

      const resolved = await lookupOptions.resolveOptions(
        {
          ...(space !== undefined ? { space } : {}),
          documentTypeKey: context.documentTypeKey,
          ...(trimmedLogId !== undefined ? { selectedLogId: trimmedLogId } : {}),
        },
        queries.map((q) => q.sourceKey)
      );

      for (const query of queries) {
        const res = resolved[query.sourceKey];
        if (!res) {
          results[query.sourceKey] = { status: 'empty', items: [] };
          continue;
        }
        results[query.sourceKey] = {
          status: res.status,
          items: res.items,
          ...(res.targetPath !== undefined ? { targetPath: res.targetPath } : {}),
          ...(res.errorMessage !== undefined ? { errorMessage: res.errorMessage } : {}),
        };
      }

      return results;
    },
  };
}

export function createDocumentDynamicValidationAdapter(
  lookupOptions: LookupOptionsPort,
  resolveSpace?: SpaceLookupResolver
): DocumentDynamicValidationPort {
  return {
    validateExistence: async (queries, context) => {
      const space = await resolveLookupSpace(
        context.spaceId,
        context.space,
        context.formData,
        resolveSpace
      );
      const rawSelectedLog =
        context.selectedLogId ??
        (typeof context.formData?.SelectDocumentLog === 'string'
          ? context.formData.SelectDocumentLog
          : undefined);
      const trimmedLogId =
        typeof rawSelectedLog === 'string' && rawSelectedLog.trim().length > 0
          ? rawSelectedLog.trim()
          : undefined;

      const resolved = await lookupOptions.validateFields(
        {
          ...(space !== undefined ? { space } : {}),
          documentTypeKey: context.documentTypeKey ?? '',
          ...(trimmedLogId !== undefined ? { selectedLogId: trimmedLogId } : {}),
        },
        queries.map((q) => ({
          queryId: q.queryId,
          fieldKey: q.fieldKey ?? q.queryId,
          sourceKey: q.sourceKey,
          value: q.valueToValidate,
          ...(q.allowUserInput !== undefined ? { allowUserInput: q.allowUserInput } : {}),
        }))
      );

      const results: Record<string, DynamicValidationResult> = {};
      for (const [queryId, res] of Object.entries(resolved)) {
        results[queryId] = {
          isValid: res.isValid,
          status: res.status,
          ...(res.targetPath !== undefined ? { targetPath: res.targetPath } : {}),
          ...(res.matchedTuple !== undefined ? { matchedTuple: res.matchedTuple } : {}),
          ...(res.errorMessage !== undefined ? { errorMessage: res.errorMessage } : {}),
        };
      }
      return results;
    },
  };
}

export function createDocumentOptionTableAdapter(
  lookupOptions: LookupOptionsPort,
  resolveSpace?: SpaceLookupResolver
): DocumentOptionTablePort {
  return {
    resolveOptionTables: async (sourceKeys, context) => {
      const space = await resolveLookupSpace(
        context.spaceId,
        context.space,
        undefined,
        resolveSpace
      );
      const trimmedLogId = context.selectedLogId?.trim();
      const resolved = await lookupOptions.resolveOptions(
        {
          ...(space !== undefined ? { space } : {}),
          documentTypeKey: context.documentTypeKey,
          ...(trimmedLogId ? { selectedLogId: trimmedLogId } : {}),
        },
        sourceKeys
      );

      const results: Record<string, DocumentOptionTableResolution> = {};
      for (const sourceKey of sourceKeys) {
        const res = resolved[sourceKey];
        if (!res) {
          results[sourceKey] = { status: 'empty', tuples: [] };
          continue;
        }
        results[sourceKey] = {
          status: res.status,
          tuples: res.tuples,
          ...(res.targetPath !== undefined ? { targetPath: res.targetPath } : {}),
          ...(res.errorMessage !== undefined ? { errorMessage: res.errorMessage } : {}),
        };
      }
      return results;
    },
  };
}

export function createCanonicalOptionsProviderAdapter(
  lookupOptions: LookupOptionsPort,
  resolveSpace?: SpaceLookupResolver
): CanonicalOptionsProviderPort {
  return {
    getCanonicalOptions: async (spaceId, field, documentTypeKey, selectedLogId) => {
      const space = await resolveLookupSpace(spaceId, undefined, undefined, resolveSpace);
      if (!space || !documentTypeKey) {
        return [];
      }
      return lookupOptions.getCanonicalOptions(
        {
          space,
          documentTypeKey,
          ...(selectedLogId !== undefined ? { selectedLogId } : {}),
        },
        field.key
      );
    },
  };
}

export function createUiProcessLockedFieldsAdapter(
  lookupOptions: LookupOptionsPort,
  resolveSpace?: SpaceLookupResolver
): UiProcessLockedFieldsPort {
  return {
    deriveLockedFields: async ({ documentTypeKey, space, selectedLogId, formData }) => {
      const explicitSpace: LookupSpaceContext | undefined = space
        ? {
            id: space.id,
            typeId: space.typeId,
            name: space.name,
            abstractStorageId: space.abstractStorageId,
          }
        : undefined;
      const resolvedSpace = await resolveLookupSpace(
        typeof formData.spaceId === 'string' ? formData.spaceId : undefined,
        explicitSpace,
        formData,
        resolveSpace
      );
      return lookupOptions.deriveLockedFields(
        {
          ...(resolvedSpace !== undefined ? { space: resolvedSpace } : {}),
          documentTypeKey,
          ...(selectedLogId !== undefined ? { selectedLogId } : {}),
        },
        formData
      );
    },
  };
}

function resolveDocumentLogOptionSource(
  options: Pick<
    LookupOptionsWiringOptions,
    'documentLogService' | 'getDocumentLogService' | 'ensureDocumentLogInitialized' | 'getDocumentSpaceService'
  >,
  context: WorkspaceExecutionContext
): DocumentLogOptionSourcePort | undefined {
  const spaceResolver = options.getDocumentSpaceService
    ? createSpaceLookupResolver(() => options.getDocumentSpaceService!(context))
    : undefined;
  const getDocumentLogService = options.getDocumentLogService
    ? () => options.getDocumentLogService!(context)
    : options.documentLogService
      ? () => options.documentLogService!
      : undefined;

  return getDocumentLogService
    ? createDocumentLogOptionSourceAdapter(
        getDocumentLogService,
        options.ensureDocumentLogInitialized,
        spaceResolver
      )
    : undefined;
}

export function createLookupOptionsService(
  options: LookupOptionsWiringOptions
): LookupOptionsPort {
  const manifestPort = createLookupManifestPort({
    manifestPort: options.manifestPort,
    manifestProvider: options.manifestProvider,
    documentSchemaRegistry: options.documentSchemaRegistry,
  });
  const driveClient =
    options.driveClient ??
    new GoogleDriveClient({
      ...(options.configProvider !== undefined ? { configProvider: options.configProvider } : {}),
    });

  const documentLogOptionSource = resolveDocumentLogOptionSource(options, {});
  const resolvedTimeoutMs = options.lookupTimeoutMs ?? options.timeoutMs;

  return new LookupOptionsService(manifestPort, {
    driveOptionSource: new DriveOptionSourceAdapter(driveClient),
    ...(documentLogOptionSource !== undefined ? { documentLogOptionSource } : {}),
    ...(resolvedTimeoutMs !== undefined ? { lookupTimeoutMs: resolvedTimeoutMs } : {}),
  });
}

export function createLookupOptionsWiring(
  options: LookupOptionsWiringOptions
): LookupOptionsWiring {
  const manifestPort = createLookupManifestPort({
    manifestPort: options.manifestPort,
    manifestProvider: options.manifestProvider,
    documentSchemaRegistry: options.documentSchemaRegistry,
  });
  const perRequestInstances = new WeakMap<WorkspaceExecutionContext, LookupOptionsPort>();
  const resolvedTimeoutMs = options.lookupTimeoutMs ?? options.timeoutMs;

  const createLookupOptions = (context?: WorkspaceExecutionContext): LookupOptionsPort => {
    const oauthCredential = context?.userOAuthToken ?? context?.gmail?.accessToken;
    const driveClient: DriveFolderListClient = oauthCredential
      ? new GoogleDriveClient({
          auth: oauthCredential,
          configProvider: options.configProvider,
        })
      : (options.driveClient ??
          new GoogleDriveClient({ configProvider: options.configProvider }));

    const documentLogOptionSource = resolveDocumentLogOptionSource(
      context
        ? options
        : {
            documentLogService: options.documentLogService,
            ensureDocumentLogInitialized: options.ensureDocumentLogInitialized,
          },
      context ?? {}
    );

    const rawDriveOptionSource: DriveOptionSourcePort = new DriveOptionSourceAdapter(driveClient);
    const driveOptionSource =
      context && options.getCacheSession
        ? new CachingDriveOptionSourceAdapter(rawDriveOptionSource, options.getCacheSession(context))
        : rawDriveOptionSource;

    return new LookupOptionsService(manifestPort, {
      driveOptionSource,
      ...(documentLogOptionSource !== undefined ? { documentLogOptionSource } : {}),
      ...(resolvedTimeoutMs !== undefined ? { lookupTimeoutMs: resolvedTimeoutMs } : {}),
    });
  };

  const getPerRequestLookupOptions = (context: WorkspaceExecutionContext): LookupOptionsPort => {
    let instance = perRequestInstances.get(context);
    if (!instance) {
      instance = createLookupOptions(context);
      perRequestInstances.set(context, instance);
    }
    return instance;
  };

  return {
    manifestPort,
    createLookupOptions,
    getPerRequestLookupOptions,
    createOptionsFetcher: (context) =>
      createOptionsFetcherAdapter(getPerRequestLookupOptions(context)),
    createDynamicValidator: (context) =>
      createDocumentDynamicValidationAdapter(getPerRequestLookupOptions(context)),
    createOptionTableResolver: (context) =>
      createDocumentOptionTableAdapter(getPerRequestLookupOptions(context)),
    createCanonicalOptionsProvider: (context) =>
      createCanonicalOptionsProviderAdapter(getPerRequestLookupOptions(context)),
    createLockedFieldsResolver: (context) =>
      createUiProcessLockedFieldsAdapter(getPerRequestLookupOptions(context)),
  };
}
