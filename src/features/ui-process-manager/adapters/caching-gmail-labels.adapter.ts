import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import type { CacheSession } from '../../../infrastructure/cache/cache-session';
import type { GmailLabelMapPort } from '../ports';

const GMAIL_LABELS_TTL_MS = 300_000; // 5 minutes

/**
 * Driven-port decorator caching GmailLabelMapPort.getLabelMap per verified principal
 * for 5 minutes under the 'gmail' namespace.
 */
export class CachingGmailLabelMapAdapter implements GmailLabelMapPort {
  constructor(
    private readonly inner: GmailLabelMapPort,
    private readonly cacheSession: CacheSession
  ) {}

  async getLabelMap(accessToken?: string): Promise<Readonly<Record<string, string>>> {
    const key = buildCacheKey('gmail:labels', ['me']);
    const labels = await this.cacheSession.getOrLoad(
      key,
      async () => Object.freeze({ ...(await this.inner.getLabelMap(accessToken)) }),
      {
        ttlMs: GMAIL_LABELS_TTL_MS,
        namespace: 'gmail',
      }
    );

    return Object.isFrozen(labels) ? labels : Object.freeze({ ...labels });
  }
}
