import type { DeepReadonly } from '../validation/json-schema';
import { estimateCacheEntryBytes, type CacheStore } from './cache-store';
import {
  extractTagPrefix,
  type CacheNamespaceStats,
  type CacheOperationOutcome,
  type CacheTelemetryLoggerPort,
} from './cache-telemetry';

export type CacheMode = 'enabled' | 'bypass' | 'disabled';

export interface CacheSessionOptions {
  store: CacheStore;
  principalKey?: string | undefined;
  enabled?: boolean | undefined;
  bypassRead?: boolean | undefined;
  telemetryLogger?: CacheTelemetryLoggerPort | undefined;
}

export interface CacheGetOrLoadOptions<T> {
  ttlMs: number;
  tags?: readonly string[] | undefined;
  shouldCache?: ((value: T) => boolean) | undefined;
  isNegative?: ((value: T) => boolean) | undefined;
  namespace?: string | undefined;
}

export interface CacheSessionSummary {
  cacheMode: CacheMode;
  namespaces: Record<string, CacheNamespaceStats>;
  invalidatedTagPrefixes: string[];
  invalidatedTagsCount: number;
}

function extractNamespaceFromKey(key: string): string {
  const firstSegment = key.split(':')[0] ?? key;
  try {
    return decodeURIComponent(firstSegment);
  } catch {
    return firstSegment;
  }
}

function roundMs(durationMs: number): number {
  return Math.max(0, Math.round(durationMs * 100) / 100);
}

/**
 * Per-request facade over CacheStore enforcing principalKey partitioning,
 * global kill-switch / absent-token pass-through, single-flight coalescing,
 * invalidation-epoch write guards, Refresh/Start Over bypass-once semantics,
 * and per-turn telemetry aggregation.
 */
export class CacheSession {
  public readonly cacheMode: CacheMode;
  public readonly bypassRead: boolean;
  private readonly store: CacheStore;
  private readonly principalKey: string | undefined;
  private readonly telemetryLogger?: CacheTelemetryLoggerPort | undefined;
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly inFlightRefreshes = new Map<string, Promise<unknown>>();
  private readonly refreshedKeys = new Set<string>();
  private readonly namespaceStats = new Map<string, CacheNamespaceStats>();
  private readonly invalidatedTagPrefixes = new Set<string>();
  private invalidatedTagsCount = 0;

  constructor(options: CacheSessionOptions) {
    this.store = options.store;
    this.principalKey = options.principalKey;
    this.telemetryLogger = options.telemetryLogger;
    this.bypassRead = options.bypassRead ?? false;
    const isGloballyEnabled =
      options.enabled ?? process.env.LIVE_API_CACHE_ENABLED !== 'false';
    if (!isGloballyEnabled || this.principalKey === undefined) {
      this.cacheMode = 'disabled';
    } else if (this.bypassRead) {
      this.cacheMode = 'bypass';
    } else {
      this.cacheMode = 'enabled';
    }
  }

  private getOrCreateStats(namespace: string): CacheNamespaceStats {
    let stats = this.namespaceStats.get(namespace);
    if (!stats) {
      stats = {
        hits: 0,
        misses: 0,
        bypasses: 0,
        coalesced: 0,
        errors: 0,
        loaderMs: 0,
      };
      this.namespaceStats.set(namespace, stats);
    }
    return stats;
  }

  private emitOperation(
    namespace: string,
    outcome: CacheOperationOutcome,
    loaderMs: number,
    entryBytes: number
  ): void {
    this.telemetryLogger?.logOperation({
      namespace,
      outcome,
      loaderMs,
      entryBytes,
    });
  }

  recordInvalidation(tags: readonly string[]): void {
    for (const tag of tags) {
      this.invalidatedTagPrefixes.add(extractTagPrefix(tag));
    }
    this.invalidatedTagsCount += tags.length;
  }

  invalidateByTags(tags: readonly string[]): number {
    this.recordInvalidation(tags);
    return this.store.invalidateByTags(tags);
  }

  getSummary(): CacheSessionSummary {
    const namespaces: Record<string, CacheNamespaceStats> = {};
    for (const [ns, stats] of this.namespaceStats.entries()) {
      namespaces[ns] = { ...stats };
    }
    return {
      cacheMode: this.cacheMode,
      namespaces,
      invalidatedTagPrefixes: Array.from(this.invalidatedTagPrefixes),
      invalidatedTagsCount: this.invalidatedTagsCount,
    };
  }

  async getOrLoad<T>(
    key: string,
    loader: () => Promise<T>,
    options: CacheGetOrLoadOptions<T>
  ): Promise<DeepReadonly<T> | T> {
    const namespace = options.namespace ?? extractNamespaceFromKey(key);
    const stats = this.getOrCreateStats(namespace);

    if (this.cacheMode === 'disabled' || this.principalKey === undefined) {
      const startedAt = performance.now();
      try {
        const value = await loader();
        const loaderMs = roundMs(performance.now() - startedAt);
        stats.bypasses += 1;
        stats.loaderMs = roundMs(stats.loaderMs + loaderMs);
        this.emitOperation(namespace, 'bypass', loaderMs, 0);
        return value;
      } catch (error) {
        const loaderMs = roundMs(performance.now() - startedAt);
        stats.errors += 1;
        stats.loaderMs = roundMs(stats.loaderMs + loaderMs);
        this.emitOperation(namespace, 'error', loaderMs, 0);
        throw error;
      }
    }

    const scopedKey = `${this.principalKey}:${key}`;
    const shouldBypassRead = this.bypassRead && !this.refreshedKeys.has(key);

    if (!shouldBypassRead) {
      const cached = this.store.get<T>(scopedKey);
      if (cached !== undefined) {
        stats.hits += 1;
        const entryBytes = this.store.getEntryBytes(scopedKey) ?? 0;
        this.emitOperation(namespace, 'hit', 0, entryBytes);
        return cached;
      }

      const existingInFlight = this.inFlight.get(scopedKey) as
        | Promise<DeepReadonly<T> | T>
        | undefined;
      if (existingInFlight) {
        stats.coalesced += 1;
        this.emitOperation(namespace, 'coalesced', 0, 0);
        return existingInFlight;
      }

      return this.runSingleFlight(
        this.inFlight,
        key,
        scopedKey,
        loader,
        options,
        false,
        namespace,
        stats
      );
    }

    const existingRefresh = this.inFlightRefreshes.get(scopedKey) as
      | Promise<DeepReadonly<T> | T>
      | undefined;
    if (existingRefresh) {
      stats.coalesced += 1;
      this.emitOperation(namespace, 'coalesced', 0, 0);
      return existingRefresh;
    }

    return this.runSingleFlight(
      this.inFlightRefreshes,
      key,
      scopedKey,
      loader,
      options,
      true,
      namespace,
      stats
    );
  }

  private runSingleFlight<T>(
    flightMap: Map<string, Promise<unknown>>,
    key: string,
    scopedKey: string,
    loader: () => Promise<T>,
    options: CacheGetOrLoadOptions<T>,
    isRefresh: boolean,
    namespace: string,
    stats: CacheNamespaceStats
  ): Promise<DeepReadonly<T> | T> {
    const epochBeforeLoad = this.store.getInvalidationEpoch();
    const pending = (async (): Promise<DeepReadonly<T> | T> => {
      const startedAt = performance.now();
      try {
        const value = await loader();
        const loaderMs = roundMs(performance.now() - startedAt);
        stats.loaderMs = roundMs(stats.loaderMs + loaderMs);
        if (isRefresh) {
          stats.bypasses += 1;
        } else {
          stats.misses += 1;
        }

        const shouldCache = options.shouldCache ? options.shouldCache(value) : true;
        const isNegative = options.isNegative ? options.isNegative(value) : false;

        if (!shouldCache) {
          if (isRefresh) {
            this.store.delete(scopedKey);
          }
          this.emitOperation(
            namespace,
            isRefresh ? 'bypass' : isNegative ? 'negative' : 'miss',
            loaderMs,
            0
          );
          return value;
        }

        if (this.store.getInvalidationEpoch() !== epochBeforeLoad) {
          this.emitOperation(
            namespace,
            isRefresh ? 'bypass' : isNegative ? 'negative' : 'miss',
            loaderMs,
            0
          );
          return value;
        }

        const storedOk = this.store.set(scopedKey, value, {
          ttlMs: options.ttlMs,
          tags: options.tags,
        });
        if (!storedOk) {
          if (isRefresh) {
            this.store.delete(scopedKey);
          }
          const oversizedBytes = estimateCacheEntryBytes(scopedKey, value);
          this.emitOperation(namespace, 'oversized', loaderMs, oversizedBytes);
          return value;
        }

        if (isRefresh) {
          this.refreshedKeys.add(key);
        }

        const entryBytes = this.store.getEntryBytes(scopedKey) ?? 0;
        const outcome: CacheOperationOutcome = isRefresh
          ? 'bypass'
          : isNegative
            ? 'negative'
            : 'miss';
        this.emitOperation(namespace, outcome, loaderMs, entryBytes);

        const stored = this.store.get<T>(scopedKey);
        return stored !== undefined ? stored : value;
      } catch (error) {
        const loaderMs = roundMs(performance.now() - startedAt);
        stats.errors += 1;
        stats.loaderMs = roundMs(stats.loaderMs + loaderMs);
        this.emitOperation(namespace, 'error', loaderMs, 0);
        throw error;
      } finally {
        flightMap.delete(scopedKey);
      }
    })();

    flightMap.set(scopedKey, pending);
    return pending;
  }
}
