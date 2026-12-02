import type { DeepReadonly } from '../validation/json-schema';
import type { CacheStore } from './cache-store';

export type CacheMode = 'enabled' | 'disabled';

export interface CacheSessionOptions {
  store: CacheStore;
  principalKey?: string | undefined;
  enabled?: boolean | undefined;
  bypassRead?: boolean | undefined;
}

export interface CacheGetOrLoadOptions<T> {
  ttlMs: number | ((value: NoInfer<T>) => number);
  tags?: readonly string[] | undefined;
  shouldCache?: ((value: NoInfer<T>) => boolean) | undefined;
  signal?: AbortSignal | undefined;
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
 * invalidation-epoch write guards, and Refresh/Start Over bypass-once semantics.
 */
export class CacheSession {
  public readonly cacheMode: CacheMode;
  public readonly bypassRead: boolean;
  private readonly store: CacheStore;
  private readonly principalKey: string | undefined;
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly inFlightRefreshes = new Map<string, Promise<unknown>>();
  private readonly refreshedKeys = new Set<string>();

  constructor(options: CacheSessionOptions) {
    this.store = options.store;
    this.principalKey = options.principalKey;
    const isGloballyEnabled =
      options.enabled ?? process.env.LIVE_API_CACHE_ENABLED !== 'false';
    this.cacheMode =
      isGloballyEnabled && this.principalKey !== undefined ? 'enabled' : 'disabled';
    this.bypassRead = options.bypassRead ?? false;
  }

  async getOrLoad<T>(
    key: string,
    loader: () => Promise<T>,
    options: CacheGetOrLoadOptions<T>
  ): Promise<DeepReadonly<T> | T> {
    if (options.signal?.aborted) {
      throw toAbortError(options.signal);
    }

    if (this.cacheMode === 'disabled' || this.principalKey === undefined) {
      return raceWithAbortSignal(loader(), options.signal);
    }

    const scopedKey = `${this.principalKey}:${key}`;
    const shouldBypassRead = this.bypassRead && !this.refreshedKeys.has(key);

    if (!shouldBypassRead) {
      const cached = this.store.get<T>(scopedKey);
      if (cached !== undefined) {
        return cached;
      }

      const existingInFlight = this.inFlight.get(scopedKey) as
        | Promise<DeepReadonly<T> | T>
        | undefined;
      if (existingInFlight) {
        return raceWithAbortSignal(existingInFlight, options.signal);
      }

      return this.runSingleFlight(this.inFlight, key, scopedKey, loader, options, false);
    }

    const existingRefresh = this.inFlightRefreshes.get(scopedKey) as
      | Promise<DeepReadonly<T> | T>
      | undefined;
    if (existingRefresh) {
      return raceWithAbortSignal(existingRefresh, options.signal);
    }

    return this.runSingleFlight(this.inFlightRefreshes, key, scopedKey, loader, options, true);
  }

  private runSingleFlight<T>(
    flightMap: Map<string, Promise<unknown>>,
    key: string,
    scopedKey: string,
    loader: () => Promise<T>,
    options: CacheGetOrLoadOptions<T>,
    isRefresh: boolean
  ): Promise<DeepReadonly<T> | T> {
    const epochBeforeLoad = this.store.getInvalidationEpoch();
    const pending = (async (): Promise<DeepReadonly<T> | T> => {
      try {
        const value = await loader();
        const shouldCache = options.shouldCache ? options.shouldCache(value) : true;
        if (!shouldCache) {
          if (isRefresh) {
            this.store.delete(scopedKey);
          }
          return value;
        }

        if (this.store.getInvalidationEpoch() !== epochBeforeLoad) {
          return value;
        }

        const ttlMs = typeof options.ttlMs === 'function' ? options.ttlMs(value) : options.ttlMs;
        const storedOk = this.store.set(scopedKey, value, {
          ttlMs,
          tags: options.tags,
        });
        if (!storedOk) {
          if (isRefresh) {
            this.store.delete(scopedKey);
          }
          return value;
        }

        if (isRefresh) {
          this.refreshedKeys.add(key);
        }

        const stored = this.store.get<T>(scopedKey);
        return stored !== undefined ? stored : value;
      } finally {
        flightMap.delete(scopedKey);
      }
    })();

    flightMap.set(scopedKey, pending);
    return raceWithAbortSignal(pending, options.signal);
  }
}
