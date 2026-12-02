import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Type, type Static } from '@sinclair/typebox';
import {
  deepFreeze,
  parseJson,
  validateAndCleanSchema,
  type DeepReadonly,
} from '../validation/json-schema';

export const WorkspaceConfigurationSchema = Type.Object({
  defaultDocumentType: Type.Optional(Type.String()),
  defaultDocumentSpaceType: Type.Optional(Type.String()),
  timeZone: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
});

export const DriveConfigurationSchema = Type.Object({
  defaultFolderName: Type.Optional(Type.String()),
  maxRetries: Type.Optional(Type.Number()),
  initialDelayMs: Type.Optional(Type.Number()),
  backoffFactor: Type.Optional(Type.Number()),
});

export const SheetsConfigurationSchema = Type.Object({
  maxRetries: Type.Optional(Type.Number()),
  initialDelayMs: Type.Optional(Type.Number()),
  backoffFactor: Type.Optional(Type.Number()),
});

export type WorkspaceConfiguration = Static<typeof WorkspaceConfigurationSchema>;
export type DriveConfiguration = Static<typeof DriveConfigurationSchema>;
export type SheetsConfiguration = Static<typeof SheetsConfigurationSchema>;

export const DEFAULT_MAX_IN_MEMORY_FILE_BYTES = 200 * 1024 * 1024;
export const MAX_IN_MEMORY_FILE_BYTES_ENV_VAR = 'MAX_IN_MEMORY_FILE_BYTES';

/**
 * Parses the optional MAX_IN_MEMORY_FILE_BYTES environment override, throwing if non-empty and invalid.
 */
export function resolveMaxInMemoryFileBytesFromEnv(): number | undefined {
  const raw = process.env[MAX_IN_MEMORY_FILE_BYTES_ENV_VAR];
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid ${MAX_IN_MEMORY_FILE_BYTES_ENV_VAR} environment variable "${raw}": must be a positive integer`
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(
      `Invalid ${MAX_IN_MEMORY_FILE_BYTES_ENV_VAR} environment variable "${raw}": must be a positive integer`
    );
  }
  return parsed;
}

export type MaxInMemoryFileBytesFn = () =>
  | Promise<number | undefined>
  | number
  | undefined;

export interface MaxInMemoryFileBytesConfigProvider {
  getMaxInMemoryFileBytes?: MaxInMemoryFileBytesFn | undefined;
}

export interface MaxInMemoryFileBytesProviderOptions {
  configProvider?: MaxInMemoryFileBytesConfigProvider | undefined;
  getMaxInMemoryFileBytes?: MaxInMemoryFileBytesFn | undefined;
}

/**
 * Builds an async provider resolving the in-memory file byte limit from an optional direct
 * override (`getMaxInMemoryFileBytes`), `configProvider`, environment override, or the
 * 200 MB default, and validates that the resolved value is a positive finite number.
 */
export function createMaxInMemoryFileBytesProvider(
  source?: MaxInMemoryFileBytesConfigProvider | MaxInMemoryFileBytesProviderOptions
): () => Promise<number> {
  const nestedConfigProvider =
    source !== undefined && 'configProvider' in source
      ? source.configProvider
      : undefined;

  return async (): Promise<number> => {
    let resolved: number | undefined;
    if (source && typeof source.getMaxInMemoryFileBytes === 'function') {
      resolved = await source.getMaxInMemoryFileBytes();
    }
    if (
      resolved === undefined &&
      nestedConfigProvider &&
      typeof nestedConfigProvider.getMaxInMemoryFileBytes === 'function'
    ) {
      resolved = await nestedConfigProvider.getMaxInMemoryFileBytes();
    }
    if (resolved === undefined) {
      resolved = resolveMaxInMemoryFileBytesFromEnv() ?? DEFAULT_MAX_IN_MEMORY_FILE_BYTES;
    }
    if (typeof resolved !== 'number' || !Number.isFinite(resolved) || resolved <= 0) {
      throw new Error(
        `Invalid maxInMemoryFileBytes configuration "${String(resolved)}": must be a positive finite number`
      );
    }
    return resolved;
  };
}

export const AppConfigurationSchema = Type.Object({
  workspace: Type.Optional(WorkspaceConfigurationSchema),
  drive: Type.Optional(DriveConfigurationSchema),
  sheets: Type.Optional(SheetsConfigurationSchema),
  maxInMemoryFileBytes: Type.Optional(
    Type.Union([Type.Integer({ minimum: 1 }), Type.Undefined()])
  ),
  templates: Type.Optional(
    Type.Union([
      Type.Record(Type.String({ minLength: 1 }), Type.String({ minLength: 1 })),
      Type.Undefined(),
    ])
  ),
});

export type AppConfiguration = Static<typeof AppConfigurationSchema>;

export const ManifestSchema = Type.Object({
  documentTypes: Type.Array(Type.String()),
  configuration: Type.Optional(AppConfigurationSchema),
  DocumentSpaceTypes: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()))),
  aliases: Type.Optional(Type.Union([Type.Record(Type.String(), Type.String()), Type.Undefined()])),
});

export type Manifest = Static<typeof ManifestSchema>;

export interface AppManifestProviderOptions {
  manifestPath?: string;
}

export class AppManifestProvider {
  private readonly manifestPath: string;
  private cachedConfiguration: DeepReadonly<AppConfiguration> | undefined = undefined;
  private cachedRawManifest: unknown = undefined;
  private cachedValidatedManifest: DeepReadonly<Manifest> | undefined = undefined;
  private isManifestLoaded = false;
  private manifestLoadPromise: Promise<DeepReadonly<Manifest>> | undefined = undefined;
  private readonly parsedSchemaCache = new Map<string, unknown>();
  private readonly inFlightSchemaReads = new Map<string, Promise<unknown>>();

  constructor(options?: AppManifestProviderOptions) {
    const manifestPath = options?.manifestPath ?? process.env.APP_MANIFEST_PATH;
    if (!manifestPath) {
      throw new Error(
        'Manifest path is not defined. Please provide options.manifestPath or set the APP_MANIFEST_PATH environment variable.'
      );
    }
    this.manifestPath = manifestPath;
  }

  private async loadManifest(): Promise<DeepReadonly<Manifest>> {
    if (this.isManifestLoaded && this.cachedValidatedManifest) {
      return this.cachedValidatedManifest;
    }
    if (this.manifestLoadPromise) {
      return this.manifestLoadPromise;
    }

    this.manifestLoadPromise = (async () => {
      let manifestContent: string;
      try {
        manifestContent = await fs.readFile(this.manifestPath, 'utf-8');
      } catch (err) {
        throw new Error(
          `Failed to read manifest file at "${this.manifestPath}": ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
      const rawData = parseJson(manifestContent, {
        filePath: this.manifestPath,
        description: 'manifest file',
      }) as Record<string, unknown>;

      const validatedManifest = validateAndCleanSchema(
        ManifestSchema,
        rawData,
        `Invalid manifest file structure at "${this.manifestPath}"`
      );

      const timeZone = validatedManifest.configuration?.workspace?.timeZone;
      if (timeZone !== undefined) {
        if (timeZone.trim().length === 0) {
          throw new Error(
            `Invalid workspace configuration at "${this.manifestPath}": timeZone must be a non-empty valid IANA timezone identifier`
          );
        }
        try {
          new Intl.DateTimeFormat(undefined, { timeZone });
        } catch (err) {
          throw new Error(
            `Invalid workspace configuration at "${this.manifestPath}": invalid IANA timeZone "${timeZone}"`,
            { cause: err }
          );
        }
      }

      const frozenManifest = deepFreeze(validatedManifest);
      this.cachedConfiguration = frozenManifest.configuration;

      const templates = frozenManifest.configuration?.templates;
      if (templates !== undefined) {
        for (const [templateKey, envVarName] of Object.entries(templates)) {
          if (templateKey.trim().length === 0 || envVarName.trim().length === 0) {
            throw new Error(
              `Invalid templates configuration at "${this.manifestPath}": templateKey "${templateKey}" and env var name must be non-empty strings`
            );
          }
        }
      }

      this.cachedRawManifest = deepFreeze(rawData);
      this.cachedValidatedManifest = frozenManifest;
      this.isManifestLoaded = true;
      return frozenManifest;
    })();

    try {
      return await this.manifestLoadPromise;
    } finally {
      this.manifestLoadPromise = undefined;
    }
  }

  async getDriveConfig(): Promise<DeepReadonly<DriveConfiguration> | undefined> {
    if (!this.isManifestLoaded) {
      try {
        await this.loadManifest();
      } catch (err) {
        throw new Error(
          `Failed to load drive config from manifest: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
    }
    return this.cachedConfiguration?.drive;
  }

  async getWorkspaceConfig(): Promise<DeepReadonly<WorkspaceConfiguration> | undefined> {
    if (!this.isManifestLoaded) {
      try {
        await this.loadManifest();
      } catch (err) {
        throw new Error(
          `Failed to load workspace config from manifest: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
    }
    return this.cachedConfiguration?.workspace;
  }

  async getSheetsConfig(): Promise<DeepReadonly<SheetsConfiguration> | undefined> {
    if (!this.isManifestLoaded) {
      try {
        await this.loadManifest();
      } catch (err) {
        throw new Error(
          `Failed to load sheets config from manifest: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
    }
    return this.cachedConfiguration?.sheets;
  }

  /**
   * Resolves the maximum in-memory file byte limit from the environment override,
   * manifest configuration, or the 200 MB default.
   */
  async getMaxInMemoryFileBytes(): Promise<number> {
    const envOverride = resolveMaxInMemoryFileBytesFromEnv();
    if (envOverride !== undefined) {
      return envOverride;
    }
    if (!this.isManifestLoaded) {
      try {
        await this.loadManifest();
      } catch (err) {
        throw new Error(
          `Failed to load maxInMemoryFileBytes from manifest: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
    }
    return this.cachedConfiguration?.maxInMemoryFileBytes ?? DEFAULT_MAX_IN_MEMORY_FILE_BYTES;
  }

  /**
   * Returns logical DocumentTemplate keys mapped to runtime environment variable names.
   */
  async getTemplatesConfig(): Promise<DeepReadonly<Record<string, string>> | undefined> {
    if (!this.isManifestLoaded) {
      try {
        await this.loadManifest();
      } catch (err) {
        throw new Error(
          `Failed to load templates config from manifest: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
    }
    return this.cachedConfiguration?.templates;
  }

  async getRawManifest(): Promise<unknown> {
    if (!this.isManifestLoaded) {
      try {
        await this.loadManifest();
      } catch (err) {
        throw new Error(
          `Failed to load raw manifest: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
    }
    return this.cachedRawManifest;
  }

  async readParsedSchema(relPath: string): Promise<unknown> {
    const manifestDir = path.dirname(this.manifestPath);
    const resolvedPath = path.resolve(manifestDir, relPath);

    if (this.parsedSchemaCache.has(resolvedPath)) {
      return this.parsedSchemaCache.get(resolvedPath);
    }

    let inFlight = this.inFlightSchemaReads.get(resolvedPath);
    if (!inFlight) {
      inFlight = (async () => {
        let content: string;
        try {
          content = await fs.readFile(resolvedPath, 'utf-8');
        } catch (err) {
          throw new Error(
            `Failed to read DocumentType file "${relPath}" at "${resolvedPath}": ${err instanceof Error ? err.message : String(err)}`,
            { cause: err }
          );
        }
        const parsed = deepFreeze(
          parseJson(content, {
            filePath: resolvedPath,
            description: `DocumentType file "${relPath}"`,
          })
        );
        this.parsedSchemaCache.set(resolvedPath, parsed);
        return parsed;
      })();
      this.inFlightSchemaReads.set(resolvedPath, inFlight);
    }

    try {
      return await inFlight;
    } finally {
      this.inFlightSchemaReads.delete(resolvedPath);
    }
  }
}



