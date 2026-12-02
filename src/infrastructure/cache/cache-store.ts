import { deepFreeze, type DeepReadonly } from '../validation/json-schema';

export const LIVE_API_CACHE_DEFAULT_MAX_BYTES = 128 * 1024 * 1024; // 128 MiB
export const LIVE_API_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024; // 2 MiB
export const LIVE_API_CACHE_MAX_TTL_MS = 900_000; // 15 minutes

export interface CacheStoreOptions {
  maxBytes?: number | undefined;
}

export interface CacheSetOptions {
  ttlMs: number;
  tags?: readonly string[] | undefined;
}

export interface CacheStoreStats {
  entries: number;
  bytes: number;
  evictionsDelta: number;
  size: number;
  totalBytes: number;
  maxBytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

interface CacheEntry {
  value: DeepReadonly<unknown>;
  expiresAt: number;
  bytes: number;
  tags: readonly string[];
}

function parseMaxBytes(explicitMaxBytes?: number): number {
  if (explicitMaxBytes !== undefined) {
    if (!Number.isSafeInteger(explicitMaxBytes) || explicitMaxBytes <= 0) {
      throw new RangeError(
        `Invalid CacheStore maxBytes: expected positive integer, received ${String(explicitMaxBytes)}`
      );
    }
    return explicitMaxBytes;
  }

  const rawEnv = process.env.LIVE_API_CACHE_MAX_BYTES;
  if (rawEnv === undefined) {
    return LIVE_API_CACHE_DEFAULT_MAX_BYTES;
  }

  const trimmed = rawEnv.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new RangeError(
      `Invalid LIVE_API_CACHE_MAX_BYTES: expected positive integer, received "${rawEnv}"`
    );
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new RangeError(
      `Invalid LIVE_API_CACHE_MAX_BYTES: expected positive integer, received "${rawEnv}"`
    );
  }
  return parsed;
}

function validateTtlMs(ttlMs: number): void {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > LIVE_API_CACHE_MAX_TTL_MS) {
    throw new RangeError(
      `Invalid cache ttlMs: expected 0 < ttlMs <= ${LIVE_API_CACHE_MAX_TTL_MS}, received ${String(ttlMs)}`
    );
  }
}

export function estimateCacheEntryBytes(key: string, value: unknown): number {
  const keyBytes = Buffer.byteLength(key, 'utf8');
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return LIVE_API_CACHE_MAX_ENTRY_BYTES + 1;
  }
  const valueBytes = serialized === undefined ? 0 : Buffer.byteLength(serialized, 'utf8');
  return keyBytes + valueBytes;
}

/**
 * In-process, memory-bounded, TTL-enforcing LRU store for the Live API Cache.
 */
export class CacheStore {
  private readonly maxBytes: number;
  private readonly entries = new Map<string, CacheEntry>();
  private totalBytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private lastReportedEvictions = 0;
  private invalidationEpoch = 0;
  private readonly tagEpochs = new Map<string, number>();

  constructor(options?: CacheStoreOptions) {
    this.maxBytes = parseMaxBytes(options?.maxBytes);
  }

  get<T>(key: string): DeepReadonly<T> | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }

    if (Date.now() >= entry.expiresAt) {
      this.entries.delete(key);
      this.totalBytes -= entry.bytes;
      this.misses += 1;
      return undefined;
    }

    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.value as DeepReadonly<T>;
  }

  set<T>(key: string, value: T, options: CacheSetOptions): boolean {
    validateTtlMs(options.ttlMs);

    const bytes = estimateCacheEntryBytes(key, value);
    if (bytes > LIVE_API_CACHE_MAX_ENTRY_BYTES || bytes > this.maxBytes) {
      return false;
    }

    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.totalBytes -= existing.bytes;
    }

    while (this.totalBytes + bytes > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.totalBytes -= oldest.bytes;
        this.evictions += 1;
      }
    }

    const frozen = deepFreeze(value);
    const normalizedTags = options.tags ? Array.from(new Set(options.tags)) : [];

    this.entries.set(key, {
      value: frozen,
      expiresAt: Date.now() + options.ttlMs,
      bytes,
      tags: normalizedTags,
    });
    this.totalBytes += bytes;
    return true;
  }

  delete(key: string): boolean {
    const existing = this.entries.get(key);
    if (!existing) {
      return false;
    }
    this.entries.delete(key);
    this.totalBytes -= existing.bytes;
    return true;
  }

  invalidateByTags(tags: readonly string[]): number {
    this.invalidationEpoch += 1;
    if (tags.length === 0) {
      return 0;
    }

    const tagSet = new Set(tags);
    for (const tag of tagSet) {
      this.tagEpochs.set(tag, this.invalidationEpoch);
    }
    let evicted = 0;

    for (const [key, entry] of this.entries.entries()) {
      if (entry.tags.some((tag) => tagSet.has(tag))) {
        this.entries.delete(key);
        this.totalBytes -= entry.bytes;
        this.evictions += 1;
        evicted += 1;
      }
    }

    return evicted;
  }

  getEntryBytes(key: string): number | undefined {
    return this.entries.get(key)?.bytes;
  }

  getInvalidationEpoch(): number {
    return this.invalidationEpoch;
  }

  getInvalidationEpochForTags(tags?: readonly string[]): number {
    if (!tags || tags.length === 0) {
      return 0;
    }
    let maxEpoch = 0;
    for (const tag of tags) {
      const epoch = this.tagEpochs.get(tag) ?? 0;
      if (epoch > maxEpoch) {
        maxEpoch = epoch;
      }
    }
    return maxEpoch;
  }

  getStats(): CacheStoreStats {
    const evictionsDelta = this.evictions - this.lastReportedEvictions;
    this.lastReportedEvictions = this.evictions;
    return {
      entries: this.entries.size,
      bytes: this.totalBytes,
      evictionsDelta,
      size: this.entries.size,
      totalBytes: this.totalBytes,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }
}
