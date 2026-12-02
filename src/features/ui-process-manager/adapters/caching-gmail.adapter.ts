import { buildCacheKey } from '../../../infrastructure/cache/cache-key';
import type { CacheSession } from '../../../infrastructure/cache/cache-session';
import type {
  UiProcessGmailAttachmentDescriptor,
  UiProcessGmailMessageDescriptor,
  UiProcessGmailPort,
} from '../ports';

const GMAIL_READ_TTL_MS = 60_000; // 60 seconds

/**
 * Driven-port decorator caching UiProcessGmailPort reads (threads, message details,
 * and message attachments) for 60 seconds per verified principal under the 'gmail' namespace.
 */
export class CachingUiProcessGmailAdapter implements UiProcessGmailPort {
  getThreadMessages?: NonNullable<UiProcessGmailPort['getThreadMessages']>;
  getMessageDetails?: NonNullable<UiProcessGmailPort['getMessageDetails']>;

  constructor(
    private readonly inner: UiProcessGmailPort,
    private readonly cacheSession: CacheSession
  ) {
    if (typeof inner.getThreadMessages === 'function') {
      const innerGetThreadMessages = inner.getThreadMessages.bind(inner);
      this.getThreadMessages = async (
        threadId: string
      ): Promise<UiProcessGmailMessageDescriptor[]> => {
        const key = buildCacheKey('gmail:thread', [threadId]);
        const result = await this.cacheSession.getOrLoad(
          key,
          () => innerGetThreadMessages(threadId),
          {
            ttlMs: GMAIL_READ_TTL_MS,
            tags: [`thread:${threadId}`],
            namespace: 'gmail',
          }
        );
        return result as UiProcessGmailMessageDescriptor[];
      };
    }

    if (typeof inner.getMessageDetails === 'function') {
      const innerGetMessageDetails = inner.getMessageDetails.bind(inner);
      this.getMessageDetails = async (
        messageId: string
      ): Promise<UiProcessGmailMessageDescriptor> => {
        const key = buildCacheKey('gmail:message', [messageId]);
        const result = await this.cacheSession.getOrLoad(
          key,
          () => innerGetMessageDetails(messageId),
          {
            ttlMs: GMAIL_READ_TTL_MS,
            tags: [`message:${messageId}`],
            namespace: 'gmail',
          }
        );
        return result as UiProcessGmailMessageDescriptor;
      };
    }
  }

  async getMessageAttachments(
    messageId: string,
    accessToken?: string
  ): Promise<UiProcessGmailAttachmentDescriptor[]> {
    const key = buildCacheKey('gmail:attachments', [messageId]);
    const result = await this.cacheSession.getOrLoad(
      key,
      () => this.inner.getMessageAttachments(messageId, accessToken),
      {
        ttlMs: GMAIL_READ_TTL_MS,
        tags: [`message:${messageId}`],
        namespace: 'gmail',
      }
    );
    return result as UiProcessGmailAttachmentDescriptor[];
  }
}
