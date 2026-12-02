import type { DeepReadonly } from '../validation/json-schema';
import type { CacheStore } from './cache-store';

export type CacheMode = 'enabled' | 'disabled';

export interface CacheSessionOptions {
  store: CacheStore;
  principalKey?: string | undefined;
  enabled?: boolean | undefined;
}

export interface CacheGetOrLoadOptions<T> {
  ttlMs: number;
  tags?: readonly string[] | undefined;
  shouldCache?: ((value: T) => boolean) | undefined;
}

/**
 * Per-request facade over CacheStore enforcing principalKey partitioning,
 * global kill-switch / absent-token pass-through, single-flight coalescing,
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
    if (this.cacheMode === 'disabled' || this.principalKey === undefined) {
      return loader();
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
      return existingInFlight;
    }

    const epochBeforeLoad = this.store.getInvalidationEpoch();
    const pending = (async (): Promise<DeepReadonly<T> | T> => {
      try {
        const value = await loader();
        const shouldCache = options.shouldCache ? options.shouldCache(value) : true;
        if (shouldCache && this.store.getInvalidationEpoch() === epochBeforeLoad) {
          this.store.set(scopedKey, value, {
            ttlMs: options.ttlMs,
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
    return pending;
  }
}
