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
  ttlMs: number | ((value: NoInfer<T>) => number);
  tags?: readonly string[] | undefined;
  shouldCache?: ((value: NoInfer<T>) => boolean) | undefined;
  preserveOnBypassSkip?: boolean | undefined;
  isNegative?: ((value: NoInfer<T>) => boolean) | undefined;
  namespace?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface CacheBatchTarget<T, TTarget = unknown> {
  key: string;
  target: TTarget;
  ttlMs: number | ((value: NoInfer<T>) => number);
  tags?: readonly string[] | undefined;
  shouldCache?: ((value: NoInfer<T>) => boolean) | undefined;
  isNegative?: ((value: NoInfer<T>) => boolean) | undefined;
  namespace?: string | undefined;
  preserveOnBypassSkip?: boolean | undefined;
}

export interface CacheGetOrLoadManyOptions {
  signal?: AbortSignal | undefined;
}

const OMITTED_BATCH_KEY = Symbol('OMITTED_BATCH_KEY');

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

function toAbortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) {
    return signal.reason;
  }
  const error = new Error('Operation aborted');
  error.name = 'AbortError';
  return error;
}

function raceWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(toAbortError(signal));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(toAbortError(signal));
    };

    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Per-request facade over CacheStore enforcing principalKey partitioning,
 * global kill-switch / absent-token pass-through, AbortSignal-decoupled single-flight coalescing,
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
    if (options.signal?.aborted) {
      throw toAbortError(options.signal);
    }

    const namespace = options.namespace ?? extractNamespaceFromKey(key);
    const stats = this.getOrCreateStats(namespace);

    if (this.cacheMode === 'disabled' || this.principalKey === undefined) {
      const startedAt = performance.now();
      try {
        const value = await raceWithAbortSignal(loader(), options.signal);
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
        return raceWithAbortSignal(existingInFlight, options.signal);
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
      return raceWithAbortSignal(existingRefresh, options.signal);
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
    const epochBeforeLoad = this.store.getInvalidationEpochForTags(options.tags);
    const pending = (async (): Promise<DeepReadonly<T> | T> => {
      const startedAt = performance.now();
      try {
        const value = await loader();
        const loaderMs = roundMs(performance.now() - startedAt);
        stats.loaderMs = roundMs(stats.loaderMs + loaderMs);
        return this.finalizeLoadedValue(
          key,
          scopedKey,
          value,
          options,
          isRefresh,
          namespace,
          stats,
          epochBeforeLoad,
          loaderMs
        );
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
    return raceWithAbortSignal(pending, options.signal);
  }

  async getOrLoadMany<T, TTarget = unknown>(
    targets: readonly CacheBatchTarget<T, TTarget>[],
    batchLoader: (
      missedTargets: readonly CacheBatchTarget<T, TTarget>[]
    ) => Promise<ReadonlyMap<string, T> | Record<string, T>>,
    options?: CacheGetOrLoadManyOptions
  ): Promise<Map<string, DeepReadonly<T> | T>> {
    if (options?.signal?.aborted) {
      throw toAbortError(options.signal);
    }
    if (targets.length === 0) {
      return new Map();
    }

    if (this.cacheMode === 'disabled' || this.principalKey === undefined) {
      return this.runDisabledBatch(targets, batchLoader, options?.signal);
    }

    const resolvedHits = new Map<string, DeepReadonly<T> | T>();
    const pendingWaiters: Array<{ key: string; promise: Promise<unknown> }> = [];
    const missedItems: Array<{
      target: CacheBatchTarget<T, TTarget>;
      scopedKey: string;
      isRefresh: boolean;
      flightMap: Map<string, Promise<unknown>>;
      namespace: string;
      stats: CacheNamespaceStats;
      epochBeforeLoad: number;
      resolve: (value: unknown) => void;
      reject: (error: unknown) => void;
    }> = [];

    for (const target of targets) {
      const namespace = target.namespace ?? extractNamespaceFromKey(target.key);
      const stats = this.getOrCreateStats(namespace);
      const scopedKey = `${this.principalKey}:${target.key}`;
      const shouldBypassRead = this.bypassRead && !this.refreshedKeys.has(target.key);

      if (!shouldBypassRead) {
        const cached = this.store.get<T>(scopedKey);
        if (cached !== undefined) {
          stats.hits += 1;
          const entryBytes = this.store.getEntryBytes(scopedKey) ?? 0;
          this.emitOperation(namespace, 'hit', 0, entryBytes);
          resolvedHits.set(target.key, cached);
          continue;
        }

        const existingInFlight = this.inFlight.get(scopedKey);
        if (existingInFlight) {
          stats.coalesced += 1;
          this.emitOperation(namespace, 'coalesced', 0, 0);
          pendingWaiters.push({ key: target.key, promise: existingInFlight });
          continue;
        }
      } else {
        const existingRefresh = this.inFlightRefreshes.get(scopedKey);
        if (existingRefresh) {
          stats.coalesced += 1;
          this.emitOperation(namespace, 'coalesced', 0, 0);
          pendingWaiters.push({ key: target.key, promise: existingRefresh });
          continue;
        }
      }

      const flightMap = shouldBypassRead ? this.inFlightRefreshes : this.inFlight;
      let resolveDeferred!: (value: unknown) => void;
      let rejectDeferred!: (error: unknown) => void;
      const deferred = new Promise<unknown>((resolve, reject) => {
        resolveDeferred = resolve;
        rejectDeferred = reject;
      });
      // Prevent unhandled rejection if caller aborts locally before batchLoader settles
      deferred.catch(() => {});

      flightMap.set(scopedKey, deferred);
      pendingWaiters.push({ key: target.key, promise: deferred });
      missedItems.push({
        target,
        scopedKey,
        isRefresh: shouldBypassRead,
        flightMap,
        namespace,
        stats,
        epochBeforeLoad: this.store.getInvalidationEpochForTags(target.tags),
        resolve: resolveDeferred,
        reject: rejectDeferred,
      });
    }

    if (missedItems.length > 0) {
      const startedAt = performance.now();
      void (async () => {
        try {
          const rawResult = await batchLoader(missedItems.map((item) => item.target));
          const loaderMs = roundMs(performance.now() - startedAt);
          const namespacesCredited = new Set<CacheNamespaceStats>();

          for (const item of missedItems) {
            if (!namespacesCredited.has(item.stats)) {
              item.stats.loaderMs = roundMs(item.stats.loaderMs + loaderMs);
              namespacesCredited.add(item.stats);
            }

            const hasValue =
              rawResult instanceof Map
                ? rawResult.has(item.target.key)
                : Object.prototype.hasOwnProperty.call(rawResult, item.target.key);

            if (!hasValue) {
              if (item.isRefresh) {
                item.stats.bypasses += 1;
              } else {
                item.stats.misses += 1;
              }
              this.emitOperation(item.namespace, item.isRefresh ? 'bypass' : 'miss', loaderMs, 0);
              item.resolve(OMITTED_BATCH_KEY);
              continue;
            }

            const value =
              rawResult instanceof Map
                ? (rawResult.get(item.target.key) as T)
                : (rawResult as Record<string, T>)[item.target.key]!;

            const storedValue = this.finalizeLoadedValue(
              item.target.key,
              item.scopedKey,
              value,
              item.target,
              item.isRefresh,
              item.namespace,
              item.stats,
              item.epochBeforeLoad,
              loaderMs
            );
            item.resolve(storedValue);
          }
        } catch (error) {
          const loaderMs = roundMs(performance.now() - startedAt);
          const namespacesCredited = new Set<CacheNamespaceStats>();
          for (const item of missedItems) {
            if (!namespacesCredited.has(item.stats)) {
              item.stats.loaderMs = roundMs(item.stats.loaderMs + loaderMs);
              namespacesCredited.add(item.stats);
            }
            item.stats.errors += 1;
            this.emitOperation(item.namespace, 'error', loaderMs, 0);
            item.reject(error);
          }
        } finally {
          for (const item of missedItems) {
            item.flightMap.delete(item.scopedKey);
          }
        }
      })();
    }

    if (pendingWaiters.length === 0) {
      return resolvedHits;
    }

    const resolvedWaiters = await raceWithAbortSignal(
      Promise.all(pendingWaiters.map(async ({ key, promise }) => ({ key, value: await promise }))),
      options?.signal
    );

    const out = new Map<string, DeepReadonly<T> | T>(resolvedHits);
    for (const { key, value } of resolvedWaiters) {
      if (value !== OMITTED_BATCH_KEY) {
        out.set(key, value as DeepReadonly<T> | T);
      }
    }
    return out;
  }

  private async runDisabledBatch<T, TTarget>(
    targets: readonly CacheBatchTarget<T, TTarget>[],
    batchLoader: (
      missedTargets: readonly CacheBatchTarget<T, TTarget>[]
    ) => Promise<ReadonlyMap<string, T> | Record<string, T>>,
    signal?: AbortSignal
  ): Promise<Map<string, DeepReadonly<T> | T>> {
    const uniqueTargets: CacheBatchTarget<T, TTarget>[] = [];
    const seenKeys = new Set<string>();
    for (const target of targets) {
      if (!seenKeys.has(target.key)) {
        seenKeys.add(target.key);
        uniqueTargets.push(target);
      }
    }

    const startedAt = performance.now();
    try {
      const rawResult = await raceWithAbortSignal(batchLoader(uniqueTargets), signal);
      const loaderMs = roundMs(performance.now() - startedAt);
      const out = new Map<string, DeepReadonly<T> | T>();
      const namespacesCredited = new Set<CacheNamespaceStats>();

      for (const target of targets) {
        const namespace = target.namespace ?? extractNamespaceFromKey(target.key);
        const stats = this.getOrCreateStats(namespace);
        stats.bypasses += 1;
        if (!namespacesCredited.has(stats)) {
          stats.loaderMs = roundMs(stats.loaderMs + loaderMs);
          namespacesCredited.add(stats);
        }
        this.emitOperation(namespace, 'bypass', loaderMs, 0);

        const hasValue =
          rawResult instanceof Map
            ? rawResult.has(target.key)
            : Object.prototype.hasOwnProperty.call(rawResult, target.key);
        if (hasValue) {
          const value =
            rawResult instanceof Map
              ? (rawResult.get(target.key) as T)
              : (rawResult as Record<string, T>)[target.key]!;
          out.set(target.key, value);
        }
      }
      return out;
    } catch (error) {
      const loaderMs = roundMs(performance.now() - startedAt);
      const namespacesCredited = new Set<CacheNamespaceStats>();
      for (const target of targets) {
        const namespace = target.namespace ?? extractNamespaceFromKey(target.key);
        const stats = this.getOrCreateStats(namespace);
        stats.errors += 1;
        if (!namespacesCredited.has(stats)) {
          stats.loaderMs = roundMs(stats.loaderMs + loaderMs);
          namespacesCredited.add(stats);
        }
        this.emitOperation(namespace, 'error', loaderMs, 0);
      }
      throw error;
    }
  }

  private finalizeLoadedValue<T>(
    key: string,
    scopedKey: string,
    value: T,
    options: Pick<
      CacheGetOrLoadOptions<T>,
      'ttlMs' | 'tags' | 'shouldCache' | 'isNegative' | 'preserveOnBypassSkip'
    >,
    isRefresh: boolean,
    namespace: string,
    stats: CacheNamespaceStats,
    epochBeforeLoad: number,
    loaderMs: number
  ): DeepReadonly<T> | T {
    if (isRefresh) {
      stats.bypasses += 1;
    } else {
      stats.misses += 1;
    }

    const shouldCache = options.shouldCache ? options.shouldCache(value) : true;
    const isNegative = options.isNegative ? options.isNegative(value) : false;

    if (!shouldCache) {
      if (isRefresh && !options.preserveOnBypassSkip) {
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

    if (this.store.getInvalidationEpochForTags(options.tags) !== epochBeforeLoad) {
      this.emitOperation(
        namespace,
        isRefresh ? 'bypass' : isNegative ? 'negative' : 'miss',
        loaderMs,
        0
      );
      return value;
    }

    const ttlMs = typeof options.ttlMs === 'function' ? options.ttlMs(value) : options.ttlMs;
    const storedOk = this.store.set(scopedKey, value, {
      ttlMs,
      tags: options.tags,
    });
    if (!storedOk) {
      if (isRefresh && !options.preserveOnBypassSkip) {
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
  }
}
