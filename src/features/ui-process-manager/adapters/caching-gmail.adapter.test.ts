import { describe, it, expect, vi, afterEach } from 'vitest';
import { CacheStore } from '../../../infrastructure/cache/cache-store';
import { CacheSession } from '../../../infrastructure/cache/cache-session';
import type {
  UiProcessGmailAttachmentDescriptor,
  UiProcessGmailMessageDescriptor,
  UiProcessGmailPort,
} from '../ports';
import { CachingUiProcessGmailAdapter } from './caching-gmail.adapter';

describe('CachingUiProcessGmailAdapter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('exposes optional getThreadMessages and getMessageDetails only when defined on inner port', () => {
    const store = new CacheStore();
    const session = new CacheSession({ store, principalKey: 'user:alice' });

    const minimalInner: UiProcessGmailPort = {
      getMessageAttachments: vi.fn(),
    };
    const minimalAdapter = new CachingUiProcessGmailAdapter(minimalInner, session);
    expect(minimalAdapter.getThreadMessages).toBeUndefined();
    expect(minimalAdapter.getMessageDetails).toBeUndefined();

    const fullInner: UiProcessGmailPort = {
      getMessageAttachments: vi.fn(),
      getThreadMessages: vi.fn(),
      getMessageDetails: vi.fn(),
    };
    const fullAdapter = new CachingUiProcessGmailAdapter(fullInner, session);
    expect(typeof fullAdapter.getThreadMessages).toBe('function');
    expect(typeof fullAdapter.getMessageDetails).toBe('function');
  });

  it('caches getThreadMessages, getMessageDetails, and getMessageAttachments for 60s per principalKey under gmail namespace', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));

    const store = new CacheStore();
    const aliceMsgs: UiProcessGmailMessageDescriptor[] = [
      { id: 'msg-1', threadId: 'th-1', subject: 'Alice Thread', attachments: [] },
    ];
    const bobMsgs: UiProcessGmailMessageDescriptor[] = [
      { id: 'msg-1', threadId: 'th-1', subject: 'Bob Thread', attachments: [] },
    ];
    const aliceDetails: UiProcessGmailMessageDescriptor = {
      id: 'msg-1',
      subject: 'Alice Details',
      attachments: [],
    };
    const aliceAtts: UiProcessGmailAttachmentDescriptor[] = [
      { id: 'att-1', title: 'Drawing.pdf', mimeType: 'application/pdf' },
    ];

    const inner: UiProcessGmailPort = {
      getThreadMessages: vi
        .fn()
        .mockResolvedValueOnce(aliceMsgs)
        .mockResolvedValueOnce([{ id: 'msg-1', threadId: 'th-1', subject: 'Alice Refetched' }])
        .mockResolvedValueOnce(bobMsgs),
      getMessageDetails: vi
        .fn()
        .mockResolvedValueOnce(aliceDetails)
        .mockResolvedValueOnce({ id: 'msg-1', subject: 'Alice Details Refetched' }),
      getMessageAttachments: vi
        .fn()
        .mockResolvedValueOnce(aliceAtts)
        .mockResolvedValueOnce([{ id: 'att-1', title: 'DrawingV2.pdf', mimeType: 'application/pdf' }]),
    };

    const s1 = new CacheSession({ store, principalKey: 'user:alice' });
    const a1 = new CachingUiProcessGmailAdapter(inner, s1);
    expect(await a1.getThreadMessages!('th-1')).toEqual(aliceMsgs);
    expect(await a1.getMessageDetails!('msg-1')).toEqual(aliceDetails);
    expect(await a1.getMessageAttachments('msg-1', 'tok-alice')).toEqual(aliceAtts);

    // Warm hits within 60s TTL
    vi.advanceTimersByTime(59_999);
    const s2 = new CacheSession({ store, principalKey: 'user:alice' });
    const a2 = new CachingUiProcessGmailAdapter(inner, s2);
    expect(await a2.getThreadMessages!('th-1')).toEqual(aliceMsgs);
    expect(await a2.getMessageDetails!('msg-1')).toEqual(aliceDetails);
    expect(await a2.getMessageAttachments('msg-1', 'tok-alice')).toEqual(aliceAtts);
    expect(inner.getThreadMessages).toHaveBeenCalledTimes(1);
    expect(inner.getMessageDetails).toHaveBeenCalledTimes(1);
    expect(inner.getMessageAttachments).toHaveBeenCalledTimes(1);
    expect(s2.getSummary().namespaces).toEqual({
      gmail: expect.objectContaining({ hits: 3, misses: 0 }),
    });

    // After 60s TTL expires, re-fetches
    vi.advanceTimersByTime(2);
    const s3 = new CacheSession({ store, principalKey: 'user:alice' });
    const a3 = new CachingUiProcessGmailAdapter(inner, s3);
    expect(await a3.getThreadMessages!('th-1')).toEqual([
      { id: 'msg-1', threadId: 'th-1', subject: 'Alice Refetched' },
    ]);
    expect(await a3.getMessageDetails!('msg-1')).toEqual({
      id: 'msg-1',
      subject: 'Alice Details Refetched',
    });
    expect(await a3.getMessageAttachments('msg-1', 'tok-alice')).toEqual([
      { id: 'att-1', title: 'DrawingV2.pdf', mimeType: 'application/pdf' },
    ]);
    expect(inner.getThreadMessages).toHaveBeenCalledTimes(2);
    expect(inner.getMessageDetails).toHaveBeenCalledTimes(2);
    expect(inner.getMessageAttachments).toHaveBeenCalledTimes(2);

    // Different principalKey is isolated
    const bobSession = new CacheSession({ store, principalKey: 'user:bob' });
    const bobAdapter = new CachingUiProcessGmailAdapter(inner, bobSession);
    expect(await bobAdapter.getThreadMessages!('th-1')).toEqual(bobMsgs);
    expect(inner.getThreadMessages).toHaveBeenCalledTimes(3);
  });

  it('caches genuinely empty thread [] while never caching thrown errors and preserving warm entries on bypassRead failure', async () => {
    const store = new CacheStore();
    const inner: UiProcessGmailPort = {
      getMessageAttachments: vi.fn(),
      getThreadMessages: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('Transient Gmail 503'))
        .mockResolvedValueOnce([{ id: 'msg-warm', threadId: 'th-err', subject: 'Warm' }])
        .mockRejectedValueOnce(new Error('Refresh failed')),
    };

    // Genuinely empty [] thread is cached
    const empty1 = new CacheSession({ store, principalKey: 'user:alice' });
    expect(await new CachingUiProcessGmailAdapter(inner, empty1).getThreadMessages!('th-empty')).toEqual([]);
    const empty2 = new CacheSession({ store, principalKey: 'user:alice' });
    expect(await new CachingUiProcessGmailAdapter(inner, empty2).getThreadMessages!('th-empty')).toEqual([]);
    expect(inner.getThreadMessages).toHaveBeenCalledTimes(1);

    // Thrown error is not cached
    const err1 = new CacheSession({ store, principalKey: 'user:alice' });
    await expect(
      new CachingUiProcessGmailAdapter(inner, err1).getThreadMessages!('th-err')
    ).rejects.toThrow('Transient Gmail 503');

    const ok1 = new CacheSession({ store, principalKey: 'user:alice' });
    expect(await new CachingUiProcessGmailAdapter(inner, ok1).getThreadMessages!('th-err')).toEqual([
      { id: 'msg-warm', threadId: 'th-err', subject: 'Warm' },
    ]);
    expect(inner.getThreadMessages).toHaveBeenCalledTimes(3);

    // Refresh bypassRead fails -> error propagates, warm entry remains intact
    const refreshErr = new CacheSession({ store, principalKey: 'user:alice', bypassRead: true });
    await expect(
      new CachingUiProcessGmailAdapter(inner, refreshErr).getThreadMessages!('th-err')
    ).rejects.toThrow('Refresh failed');

    const afterErr = new CacheSession({ store, principalKey: 'user:alice' });
    expect(await new CachingUiProcessGmailAdapter(inner, afterErr).getThreadMessages!('th-err')).toEqual([
      { id: 'msg-warm', threadId: 'th-err', subject: 'Warm' },
    ]);
    expect(inner.getThreadMessages).toHaveBeenCalledTimes(4);
  });

  it('invalidates thread:<threadId> and message:<messageId> tags', async () => {
    const store = new CacheStore();
    const inner: UiProcessGmailPort = {
      getThreadMessages: vi
        .fn()
        .mockResolvedValueOnce([{ id: 'm1', threadId: 'th-tag' }])
        .mockResolvedValueOnce([{ id: 'm1', threadId: 'th-tag', subject: 'Updated' }]),
      getMessageDetails: vi
        .fn()
        .mockResolvedValueOnce({ id: 'm1', subject: 'Old' })
        .mockResolvedValueOnce({ id: 'm1', subject: 'New' }),
      getMessageAttachments: vi
        .fn()
        .mockResolvedValueOnce([{ id: 'a1', title: 'Old.pdf', mimeType: 'application/pdf' }])
        .mockResolvedValueOnce([{ id: 'a1', title: 'New.pdf', mimeType: 'application/pdf' }]),
    };

    const s1 = new CacheSession({ store, principalKey: 'user:alice' });
    const a1 = new CachingUiProcessGmailAdapter(inner, s1);
    await a1.getThreadMessages!('th-tag');
    await a1.getMessageDetails!('m1');
    await a1.getMessageAttachments('m1');

    store.invalidateByTags(['thread:th-tag', 'message:m1']);

    const s2 = new CacheSession({ store, principalKey: 'user:alice' });
    const a2 = new CachingUiProcessGmailAdapter(inner, s2);
    expect(await a2.getThreadMessages!('th-tag')).toEqual([
      { id: 'm1', threadId: 'th-tag', subject: 'Updated' },
    ]);
    expect(await a2.getMessageDetails!('m1')).toEqual({ id: 'm1', subject: 'New' });
    expect(await a2.getMessageAttachments('m1')).toEqual([
      { id: 'a1', title: 'New.pdf', mimeType: 'application/pdf' },
    ]);
  });

  it('passes through without caching when principalKey is undefined', async () => {
    const store = new CacheStore();
    const inner: UiProcessGmailPort = {
      getMessageAttachments: vi.fn().mockResolvedValue([]),
      getThreadMessages: vi.fn().mockResolvedValue([]),
      getMessageDetails: vi.fn().mockResolvedValue({ id: 'm1' }),
    };

    const s1 = new CacheSession({ store, principalKey: undefined });
    const s2 = new CacheSession({ store, principalKey: undefined });
    await new CachingUiProcessGmailAdapter(inner, s1).getThreadMessages!('th-1');
    await new CachingUiProcessGmailAdapter(inner, s2).getThreadMessages!('th-1');
    await new CachingUiProcessGmailAdapter(inner, s1).getMessageDetails!('m1');
    await new CachingUiProcessGmailAdapter(inner, s2).getMessageDetails!('m1');
    await new CachingUiProcessGmailAdapter(inner, s1).getMessageAttachments('m1');
    await new CachingUiProcessGmailAdapter(inner, s2).getMessageAttachments('m1');

    expect(inner.getThreadMessages).toHaveBeenCalledTimes(2);
    expect(inner.getMessageDetails).toHaveBeenCalledTimes(2);
    expect(inner.getMessageAttachments).toHaveBeenCalledTimes(2);
  });
});
