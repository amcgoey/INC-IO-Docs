import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import type { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { DeepReadonly } from '../../../infrastructure/validation/json-schema';
import type { DocumentSpace, StorageContextConfig, StorageLocation } from '../domain';
import type { DocumentSpaceStoragePort } from '../ports';

const FETCH_SPACES_TTL_MS = 300_000; // 5 minutes

function canonicalizeConfig(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeConfig);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeConfig(entry);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Driven-port decorator caching DocumentSpaceStoragePort.fetchSpaces per verified principal
 * for 5 minutes with space-type:<typeId> tags, while passing resolveStorageLocation through.
 */
export class CachingDocumentSpaceStorageAdapter implements DocumentSpaceStoragePort {
  constructor(
    private readonly inner: DocumentSpaceStoragePort,
    private readonly cacheSession: CacheSession
  ) {}

  async fetchSpaces(
    config: DeepReadonly<StorageContextConfig>,
    typeId: string
  ): Promise<DocumentSpace[]> {
    const key = buildCacheKey('document-space:spaces', [
      typeId,
      JSON.stringify(canonicalizeConfig(config)),
    ]);

    const result = await this.cacheSession.getOrLoad(
      key,
      () => this.inner.fetchSpaces(config, typeId),
      {
        ttlMs: FETCH_SPACES_TTL_MS,
        tags: [`space-type:${typeId}`],
      }
    );

    return result as DocumentSpace[];
  }

  resolveStorageLocation(abstractStorageId: string): Promise<StorageLocation> {
    return this.inner.resolveStorageLocation(abstractStorageId);
  }
}
