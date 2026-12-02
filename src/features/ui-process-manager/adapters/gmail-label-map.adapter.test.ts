import { describe, it, expect, vi } from 'vitest';
import type { GoogleGmailClient } from '../../../infrastructure/gmail/gmail-client';
import { GmailLabelMapAdapter } from './gmail-label-map.adapter';

describe('GmailLabelMapAdapter', () => {
  it('delegates to GoogleGmailClient.listLabels with resolved auth token and returns a frozen map', async () => {
    const listLabels = vi.fn().mockResolvedValue({
      Label_1: 'Projects/123 Main St',
      Label_2: 'Submittals',
    });
    const mockClient = { listLabels } as unknown as GoogleGmailClient;

    const adapter = new GmailLabelMapAdapter(mockClient, 'default-token');
    const result = await adapter.getLabelMap();

    expect(listLabels).toHaveBeenCalledTimes(1);
    expect(listLabels).toHaveBeenCalledWith({ auth: 'default-token' });
    expect(result).toEqual({
      Label_1: 'Projects/123 Main St',
      Label_2: 'Submittals',
    });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('prefers explicit per-call accessToken over default token and omits auth when neither is provided', async () => {
    const listLabels = vi.fn().mockResolvedValue({ Label_1: 'Custom' });
    const mockClient = { listLabels } as unknown as GoogleGmailClient;

    const withDefault = new GmailLabelMapAdapter(mockClient, 'default-token');
    await withDefault.getLabelMap('override-token');
    expect(listLabels).toHaveBeenNthCalledWith(1, { auth: 'override-token' });

    const withoutToken = new GmailLabelMapAdapter(mockClient);
    await withoutToken.getLabelMap();
    expect(listLabels).toHaveBeenNthCalledWith(2, undefined);
  });

  it('propagates errors thrown by listLabels without swallowing them', async () => {
    const listLabels = vi.fn().mockRejectedValue(new Error('Gmail API 503'));
    const mockClient = { listLabels } as unknown as GoogleGmailClient;

    const adapter = new GmailLabelMapAdapter(mockClient, 'tok-err');
    await expect(adapter.getLabelMap()).rejects.toThrow('Gmail API 503');
  });
});
