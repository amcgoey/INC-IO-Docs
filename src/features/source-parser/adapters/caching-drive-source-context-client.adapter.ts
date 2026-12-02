import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import type { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { DriveSourceContextClientPort, DriveSourceFileMetadata } from '../ports';

const GET_FILE_TTL_MS = 120_000; // 2 minutes
const LIST_SHARED_DRIVES_TTL_MS = 300_000; // 5 minutes

type ListSharedDrivesResult = Awaited<
  ReturnType<NonNullable<DriveSourceContextClientPort['listSharedDrives']>>
>;

/**
 * Driven-port decorator caching DriveSourceContextClientPort.getFile (2 min, file:<fileId> tag)
 * and optional listSharedDrives (5 min, no mutation tag) per verified principal.
 */
export class CachingDriveSourceContextClientAdapter implements DriveSourceContextClientPort {
  listSharedDrives?: NonNullable<DriveSourceContextClientPort['listSharedDrives']>;

  constructor(
    private readonly inner: DriveSourceContextClientPort,
    private readonly cacheSession: CacheSession
  ) {
    if (typeof inner.listSharedDrives === 'function') {
      const innerListSharedDrives = inner.listSharedDrives.bind(inner);
      this.listSharedDrives = async (options?: { pageSize?: number; pageToken?: string }) => {
        const key = buildCacheKey('source-parser:shared-drives', [
          options?.pageSize ?? '',
          options?.pageToken ?? '',
        ]);
        const result = await this.cacheSession.getOrLoad(
          key,
          () => innerListSharedDrives(options),
          {
            ttlMs: LIST_SHARED_DRIVES_TTL_MS,
          }
        );
        return result as ListSharedDrivesResult;
      };
    }
  }

  async getFile(fileId: string): Promise<DriveSourceFileMetadata> {
    const key = buildCacheKey('source-parser:drive-file', [fileId]);
    const result = await this.cacheSession.getOrLoad(
      key,
      () => this.inner.getFile(fileId),
      {
        ttlMs: GET_FILE_TTL_MS,
        tags: [`file:${fileId}`],
      }
    );
    return result as DriveSourceFileMetadata;
  }
}
