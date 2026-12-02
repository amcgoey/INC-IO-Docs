import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import type { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { FormExtractOutcome, FormExtractTarget, FormExtractorPort } from '../ports';

const FORM_EXTRACT_TTL_MS = 120_000; // 2 minutes

/**
 * Driven-port decorator caching FormExtractorPort.extractFormFields (2 min, file:<id> tag)
 * for non-transient outcomes ('ok', 'encrypted', 'corrupted', 'file_too_large') per verified principal,
 * while preserving warm entries when Refresh yields 'source_error'.
 */
export class CachingFormExtractorAdapter implements FormExtractorPort {
  constructor(
    private readonly inner: FormExtractorPort,
    private readonly cacheSession: CacheSession
  ) {}

  async extractFormFields(item: FormExtractTarget): Promise<FormExtractOutcome> {
    const key = buildCacheKey('source-parser:form', [
      item.mimeType,
      item.id,
      item.size ?? '',
    ]);
    const result = await this.cacheSession.getOrLoad(
      key,
      () => this.inner.extractFormFields(item),
      {
        ttlMs: FORM_EXTRACT_TTL_MS,
        tags: [`file:${item.id}`],
        shouldCache: (outcome) => outcome.status !== 'source_error',
        preserveOnBypassSkip: true,
        namespace: 'source-parser',
      }
    );
    return result as FormExtractOutcome;
  }
}
