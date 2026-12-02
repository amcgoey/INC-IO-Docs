import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import type { CacheSession } from '../../../infrastructure/cache/cache-session';
import type {
  DocumentLogOperationOptions,
  LogDiscoveryPort,
  LogDiscoveryQuery,
  LogResolutionCandidate,
} from '../ports';

const POSITIVE_TTL_MS = 120_000; // 2 minutes
const NEGATIVE_TTL_MS = 30_000; // 30 seconds

type GetFileFn = NonNullable<LogDiscoveryPort['getFile']>;
type ResolveFolderPathFn = NonNullable<LogDiscoveryPort['resolveFolderPath']>;
type EnsureFolderPathFn = NonNullable<LogDiscoveryPort['ensureFolderPath']>;
type CopyFileFn = NonNullable<LogDiscoveryPort['copyFile']>;

/**
 * Driven-port decorator caching LogDiscoveryPort reads per verified principal
 * with 120s positive TTLs, 30s negative TTLs for empty spreadsheet searches,
 * and AbortSignal-decoupled single-flight coalescing.
 */
export class CachingLogDiscoveryAdapter implements LogDiscoveryPort {
  public readonly getFile?: GetFileFn;
  public readonly resolveFolderPath?: ResolveFolderPathFn;
  public readonly ensureFolderPath?: EnsureFolderPathFn;
  public readonly copyFile?: CopyFileFn;

  constructor(
    private readonly inner: LogDiscoveryPort,
    private readonly cacheSession: CacheSession
  ) {
    if (typeof inner.getFile === 'function') {
      const innerGetFile = inner.getFile.bind(inner);
      this.getFile = (fileId, options) => this.cachedGetFile(innerGetFile, fileId, options);
    }
    if (typeof inner.resolveFolderPath === 'function') {
      const innerResolveFolderPath = inner.resolveFolderPath.bind(inner);
      this.resolveFolderPath = (rootFolderId, pathSegments, options) =>
        this.cachedResolveFolderPath(innerResolveFolderPath, rootFolderId, pathSegments, options);
    }
    if (typeof inner.ensureFolderPath === 'function') {
      this.ensureFolderPath = inner.ensureFolderPath.bind(inner);
    }
    if (typeof inner.copyFile === 'function') {
      this.copyFile = inner.copyFile.bind(inner);
    }
  }

  async searchSpreadsheets(
    query: LogDiscoveryQuery,
    options?: DocumentLogOperationOptions
  ): Promise<LogResolutionCandidate[]> {
    const key = buildCacheKey('document-log:discovery:search', [
      query.targetName,
      query.exactMatch ?? false,
      query.sharedDriveId ?? '',
      JSON.stringify(query.mimeTypes ?? []),
    ]);

    const tags = query.sharedDriveId
      ? ['discovery:spreadsheets', `space:${query.sharedDriveId}`]
      : ['discovery:spreadsheets'];

    const result = await this.cacheSession.getOrLoad(
      key,
      () => this.inner.searchSpreadsheets(query),
      {
        ttlMs: (value) => (value.length > 0 ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
        tags,
        isNegative: (value) => value.length === 0,
        signal: options?.signal,
      }
    );

    return result as LogResolutionCandidate[];
  }

  private async cachedGetFile(
    innerGetFile: GetFileFn,
    fileId: string,
    options?: DocumentLogOperationOptions
  ): ReturnType<GetFileFn> {
    const key = buildCacheKey('document-log:discovery:file', [fileId]);
    const result = await this.cacheSession.getOrLoad(
      key,
      () => innerGetFile(fileId),
      {
        ttlMs: POSITIVE_TTL_MS,
        tags: [`log:${fileId}`],
        signal: options?.signal,
      }
    );
    return result as Awaited<ReturnType<GetFileFn>>;
  }

  private async cachedResolveFolderPath(
    innerResolveFolderPath: ResolveFolderPathFn,
    rootFolderId: string,
    pathSegments: string[],
    options?: DocumentLogOperationOptions
  ): ReturnType<ResolveFolderPathFn> {
    const key = buildCacheKey('document-log:discovery:folder-path', [
      rootFolderId,
      JSON.stringify(pathSegments),
    ]);
    const result = await this.cacheSession.getOrLoad(
      key,
      () => innerResolveFolderPath(rootFolderId, pathSegments),
      {
        ttlMs: POSITIVE_TTL_MS,
        tags: [`space:${rootFolderId}`],
        signal: options?.signal,
      }
    );
    return result as Awaited<ReturnType<ResolveFolderPathFn>>;
  }
}
