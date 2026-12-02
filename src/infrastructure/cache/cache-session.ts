import type { DeepReadonly } from '../validation/json-schema';
import type { CacheStore } from './cache-store';

export type CacheMode = 'enabled' | 'disabled';

export interface CacheSessionOptions {
  store: CacheStore;
  principalKey?: string | undefined;
  enabled?: boolean | undefined;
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
 * and invalidation-epoch write guards.
 */
export class CacheSession {
  public readonly cacheMode: CacheMode;
  private readonly store: CacheStore;
  private readonly principalKey: string | undefined;
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(options: CacheSessionOptions) {
    this.store = options.store;
    this.principalKey = options.principalKey;
    const isGloballyEnabled =
      options.enabled ?? process.env.LIVE_API_CACHE_ENABLED !== 'false';
    this.cacheMode =
      isGloballyEnabled && this.principalKey !== undefined ? 'enabled' : 'disabled';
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

    const epochBeforeLoad = this.store.getInvalidationEpoch();
    const pending = (async (): Promise<DeepReadonly<T> | T> => {
      try {
        const value = await loader();
        const shouldCache = options.shouldCache ? options.shouldCache(value) : true;
        if (shouldCache && this.store.getInvalidationEpoch() === epochBeforeLoad) {
          const ttlMs =
            typeof options.ttlMs === 'function' ? options.ttlMs(value) : options.ttlMs;
          this.store.set(scopedKey, value, {
            ttlMs,
            tags: options.tags,
          });
          const stored = this.store.get<T>(scopedKey);
          if (stored !== undefined) {
            return stored;
          }
        }
        return value;
      } finally {
        this.inFlight.delete(scopedKey);
      }
    })();

    this.inFlight.set(scopedKey, pending);
    return raceWithAbortSignal(pending, options.signal);
  }
}
