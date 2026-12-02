import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import type { CacheSession } from '../../../infrastructure/cache/cache-session';
import type {
  DocumentLogOperationOptions,
  InsertLogRowRequest,
  InsertLogRowResult,
  LogStoragePort,
  ReadLogRowsRequest,
  ReadLogRowsResult,
  ReadNamedRangeEntry,
  ReadNamedRangesRequest,
} from '../ports';

const READ_ROWS_TTL_MS = 60_000; // 60 seconds
const NAMED_RANGE_FOUND_TTL_MS = 120_000; // 2 minutes
const NAMED_RANGE_MISSING_TTL_MS = 30_000; // 30 seconds
const DOCUMENT_LOG_CACHE_NAMESPACE = 'document-log';

type WriteRowsBatchFn = NonNullable<LogStoragePort['writeRowsBatch']>;
type ReadNamedRangesFn = NonNullable<LogStoragePort['readNamedRanges']>;

/**
 * Driven-port decorator caching LogStoragePort reads (`readRows`, `readNamedRanges`)
 * per verified principal while passing writes (`insertRow`, `writeRowsBatch`) through uncached.
 */
export class CachingLogStorageAdapter implements LogStoragePort {
  public readonly writeRowsBatch?: WriteRowsBatchFn;
  public readonly readNamedRanges?: ReadNamedRangesFn;

  constructor(
    private readonly inner: LogStoragePort,
    private readonly cacheSession: CacheSession
  ) {
    if (typeof inner.writeRowsBatch === 'function') {
      this.writeRowsBatch = inner.writeRowsBatch.bind(inner);
    }
    if (typeof inner.readNamedRanges === 'function') {
      const innerReadNamedRanges = inner.readNamedRanges.bind(inner);
      this.readNamedRanges = (request, options) =>
        this.cachedReadNamedRanges(innerReadNamedRanges, request, options);
    }
  }

  insertRow(request: InsertLogRowRequest): Promise<InsertLogRowResult> {
    return this.inner.insertRow(request);
  }

  async readRows(request: ReadLogRowsRequest): Promise<ReadLogRowsResult> {
    const key = buildCacheKey('document-log:rows', [
      request.target.spreadsheetId,
      request.target.sheetName,
      request.target.rangeName,
      request.target.extentMarker,
      request.target.groupDividerMarker,
      JSON.stringify(request.linkColumns ?? []),
    ]);

    const result = await this.cacheSession.getOrLoad(
      key,
      () => this.inner.readRows(request),
      {
        ttlMs: READ_ROWS_TTL_MS,
        tags: [`log:${request.target.spreadsheetId}`],
        namespace: DOCUMENT_LOG_CACHE_NAMESPACE,
      }
    );

    return result as ReadLogRowsResult;
  }

  private async cachedReadNamedRanges(
    innerReadNamedRanges: ReadNamedRangesFn,
    request: ReadNamedRangesRequest,
    options?: DocumentLogOperationOptions
  ): Promise<Record<string, ReadNamedRangeEntry>> {
    const tag = `log:${request.spreadsheetId}`;
    const batchTargets = request.targets.map((target) => ({
      key: buildCacheKey('document-log:named-ranges', [
        request.spreadsheetId,
        target.sheetName,
        target.rangeName,
      ]),
      target,
      ttlMs: (entry: ReadNamedRangeEntry) =>
        entry.status === 'found' ? NAMED_RANGE_FOUND_TTL_MS : NAMED_RANGE_MISSING_TTL_MS,
      tags: [tag],
      isNegative: (entry: ReadNamedRangeEntry) => entry.status === 'missing_range',
      namespace: DOCUMENT_LOG_CACHE_NAMESPACE,
    }));

    const loaded = await this.cacheSession.getOrLoadMany<
      ReadNamedRangeEntry,
      ReadNamedRangesRequest['targets'][number]
    >(
      batchTargets,
      async (missedBatchTargets) => {
        const rawResult = await innerReadNamedRanges({
          spreadsheetId: request.spreadsheetId,
          targets: missedBatchTargets.map((item) => item.target),
        });
        const mapped = new Map<string, ReadNamedRangeEntry>();
        for (const item of missedBatchTargets) {
          if (Object.prototype.hasOwnProperty.call(rawResult, item.target.key)) {
            mapped.set(item.key, rawResult[item.target.key]!);
          }
        }
        return mapped;
      },
      options?.signal ? { signal: options.signal } : undefined
    );

    const out: Record<string, ReadNamedRangeEntry> = {};
    for (let i = 0; i < request.targets.length; i += 1) {
      const target = request.targets[i]!;
      const cacheKey = batchTargets[i]!.key;
      if (loaded.has(cacheKey)) {
        out[target.key] = loaded.get(cacheKey) as ReadNamedRangeEntry;
      }
    }
    return out;
  }
}
