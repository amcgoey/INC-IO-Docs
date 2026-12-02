import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import type { CacheSession } from '../../../infrastructure/cache/cache-session';
import type {
  DriveOptionFolderResult,
  DriveOptionSourcePort,
  LookupValidationStatus,
} from '../ports';

const POSITIVE_TTL_MS = 120_000; // 2 minutes
const NEGATIVE_TTL_MS = 30_000; // 30 seconds

const LIST_FOLDERS_NEGATIVE_STATUSES = new Set<DriveOptionFolderResult['status']>([
  'empty',
  'path_not_found',
  'ambiguous_path',
]);

const VALIDATE_FOLDER_NEGATIVE_STATUSES = new Set<LookupValidationStatus>([
  'option_not_found',
  'path_not_found',
  'ambiguous_path',
  'ambiguous_option',
]);

type ValidateFolderExistenceFn = NonNullable<DriveOptionSourcePort['validateFolderExistence']>;

/**
 * Driven-port decorator caching DriveOptionSourcePort reads per verified principal
 * with 120s positive TTLs, 30s negative TTLs, space:<spaceStorageId> tags,
 * and AbortSignal-decoupled single-flight coalescing.
 */
export class CachingDriveOptionSourceAdapter implements DriveOptionSourcePort {
  public readonly validateFolderExistence?: ValidateFolderExistenceFn;

  constructor(
    private readonly inner: DriveOptionSourcePort,
    private readonly cacheSession: CacheSession
  ) {
    if (typeof inner.validateFolderExistence === 'function') {
      const innerValidate = inner.validateFolderExistence.bind(inner);
      this.validateFolderExistence = (params) =>
        this.cachedValidateFolderExistence(innerValidate, params);
    }
  }

  async listFoldersAtPath(params: {
    spaceStorageId: string;
    relativePath?: string | undefined;
    maxItems?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<DriveOptionFolderResult> {
    const key = buildCacheKey('lookup-options:drive-folders', [
      params.spaceStorageId,
      params.relativePath ?? '',
      params.maxItems ?? '',
    ]);

    const forwardParams = {
      spaceStorageId: params.spaceStorageId,
      ...(params.relativePath !== undefined ? { relativePath: params.relativePath } : {}),
      ...(params.maxItems !== undefined ? { maxItems: params.maxItems } : {}),
    };

    const result = await this.cacheSession.getOrLoad(
      key,
      () => this.inner.listFoldersAtPath(forwardParams),
      {
        ttlMs: (value) => (value.status === 'ready' ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
        tags: [`space:${params.spaceStorageId}`],
        shouldCache: (value) =>
          value.status === 'ready' || LIST_FOLDERS_NEGATIVE_STATUSES.has(value.status),
        isNegative: (value) => LIST_FOLDERS_NEGATIVE_STATUSES.has(value.status),
        signal: params.signal,
      }
    );

    return result as DriveOptionFolderResult;
  }

  private async cachedValidateFolderExistence(
    innerValidate: ValidateFolderExistenceFn,
    params: Parameters<ValidateFolderExistenceFn>[0]
  ): ReturnType<ValidateFolderExistenceFn> {
    const key = buildCacheKey('lookup-options:drive-folder-exists', [
      params.spaceStorageId,
      params.relativePath ?? '',
      params.value,
      params.allowUserInput ?? false,
    ]);

    const forwardParams = {
      spaceStorageId: params.spaceStorageId,
      ...(params.relativePath !== undefined ? { relativePath: params.relativePath } : {}),
      value: params.value,
      ...(params.allowUserInput !== undefined ? { allowUserInput: params.allowUserInput } : {}),
    };

    const result = await this.cacheSession.getOrLoad(
      key,
      () => innerValidate(forwardParams),
      {
        ttlMs: (value) => (value.status === 'valid' ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
        tags: [`space:${params.spaceStorageId}`],
        shouldCache: (value) =>
          value.status === 'valid' || VALIDATE_FOLDER_NEGATIVE_STATUSES.has(value.status),
        isNegative: (value) => VALIDATE_FOLDER_NEGATIVE_STATUSES.has(value.status),
        signal: params.signal,
      }
    );

    return result as Awaited<ReturnType<ValidateFolderExistenceFn>>;
  }
}
