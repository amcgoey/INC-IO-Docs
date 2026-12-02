import type { GoogleGmailClient } from '../../../infrastructure/gmail/gmail-client';
import type { GmailLabelMapPort } from '../ports';

/**
 * Driven adapter fetching Gmail user label ID -> name mappings via stateless GoogleGmailClient.listLabels.
 */
export class GmailLabelMapAdapter implements GmailLabelMapPort {
  constructor(
    private readonly gmailClient: GoogleGmailClient,
    private readonly defaultAccessToken?: string | undefined
  ) {}

  async getLabelMap(accessToken?: string): Promise<Readonly<Record<string, string>>> {
    const resolvedToken = accessToken ?? this.defaultAccessToken;
    const labels = await this.gmailClient.listLabels(
      resolvedToken !== undefined ? { auth: resolvedToken } : undefined
    );
    return Object.freeze({ ...labels });
  }
}
