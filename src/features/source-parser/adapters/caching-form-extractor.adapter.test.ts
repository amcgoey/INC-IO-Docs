import { afterEach, describe, expect, it, vi } from 'vitest';
import { CacheSession } from '../../../infrastructure/cache/cache-session';
import { CacheStore } from '../../../infrastructure/cache/cache-store';
import type { FormExtractOutcome, FormExtractTarget, FormExtractorPort } from '../ports';
import { CachingFormExtractorAdapter } from './caching-form-extractor.adapter';

describe('CachingFormExtractorAdapter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<FormExtractOutcome>([
    { status: 'ok', widgetCount: 2, fields: { Response: 'NET', Date: '2026-12-01' } },
    { status: 'encrypted' },
    { status: 'corrupted' },
    { status: 'file_too_large' },
  ])('caches $status outcomes for 2 minutes per verified principal and keys on mimeType, id, and optional size', async (outcome) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));

    const store = new CacheStore();
    const inner: FormExtractorPort = {
      extractFormFields: vi.fn().mockResolvedValue(outcome),
    };

    const target: FormExtractTarget = {
      id: 'file-1',
      mimeType: 'application/pdf',
      size: 2048,
    };

    const aliceTurn1 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    const aliceTurn2 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );

    expect(await aliceTurn1.extractFormFields(target)).toEqual(outcome);
    expect(await aliceTurn2.extractFormFields(target)).toEqual(outcome);
    expect(inner.extractFormFields).toHaveBeenCalledTimes(1);

    // Different size does not collide
    await aliceTurn2.extractFormFields({ ...target, size: 4096 });
    expect(inner.extractFormFields).toHaveBeenCalledTimes(2);

    // Different mimeType does not collide
    await aliceTurn2.extractFormFields({
      id: 'file-1',
      mimeType: 'application/vnd.google-apps.document',
      size: 2048,
    });
    expect(inner.extractFormFields).toHaveBeenCalledTimes(3);

    // Distinct principal is isolated
    const bobTurn1 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:bob' })
    );
    await bobTurn1.extractFormFields(target);
    expect(inner.extractFormFields).toHaveBeenCalledTimes(4);

    // Expires after 2 minutes (120_000 ms)
    vi.advanceTimersByTime(120_001);
    const aliceTurn3 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    await aliceTurn3.extractFormFields(target);
    expect(inner.extractFormFields).toHaveBeenCalledTimes(5);
  });

  it('never caches source_error outcomes or thrown errors', async () => {
    const store = new CacheStore();
    const inner: FormExtractorPort = {
      extractFormFields: vi
        .fn()
        .mockResolvedValueOnce({ status: 'source_error' })
        .mockRejectedValueOnce(new Error('503 Service Unavailable'))
        .mockResolvedValueOnce({ status: 'ok', widgetCount: 1, fields: { A: '1' } }),
    };

    const target: FormExtractTarget = { id: 'file-err', mimeType: 'application/pdf' };

    const turn1 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    expect(await turn1.extractFormFields(target)).toEqual({ status: 'source_error' });

    const turn2 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    await expect(turn2.extractFormFields(target)).rejects.toThrow('503 Service Unavailable');

    const turn3 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    expect(await turn3.extractFormFields(target)).toEqual({
      status: 'ok',
      widgetCount: 1,
      fields: { A: '1' },
    });
    expect(inner.extractFormFields).toHaveBeenCalledTimes(3);
  });

  it('tags entries with file:<id> so file invalidation clears cached form outcomes', async () => {
    const store = new CacheStore();
    const inner: FormExtractorPort = {
      extractFormFields: vi
        .fn()
        .mockResolvedValueOnce({ status: 'ok', widgetCount: 1, fields: { A: 'v1' } })
        .mockResolvedValueOnce({ status: 'ok', widgetCount: 1, fields: { A: 'v2' } }),
    };

    const target: FormExtractTarget = { id: 'file-tag', mimeType: 'application/pdf' };

    const turn1 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    expect(await turn1.extractFormFields(target)).toEqual({
      status: 'ok',
      widgetCount: 1,
      fields: { A: 'v1' },
    });

    store.invalidateByTags(['file:file-tag']);

    const turn2 = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    expect(await turn2.extractFormFields(target)).toEqual({
      status: 'ok',
      widgetCount: 1,
      fields: { A: 'v2' },
    });
    expect(inner.extractFormFields).toHaveBeenCalledTimes(2);
  });

  it('preserves existing warm entry on source_error or thrown error during bypassRead Refresh', async () => {
    const store = new CacheStore();
    const warmOutcome: FormExtractOutcome = {
      status: 'ok',
      widgetCount: 1,
      fields: { Response: 'NET' },
    };
    const inner: FormExtractorPort = {
      extractFormFields: vi
        .fn()
        .mockResolvedValueOnce(warmOutcome)
        .mockResolvedValueOnce({ status: 'source_error' })
        .mockRejectedValueOnce(new Error('Transient Drive 502')),
    };

    const target: FormExtractTarget = { id: 'file-refresh', mimeType: 'application/pdf', size: 100 };

    // Warm turn
    const warmAdapter = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    expect(await warmAdapter.extractFormFields(target)).toEqual(warmOutcome);

    // Refresh turn returning source_error preserves warm entry
    const refreshSourceErrorAdapter = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice', bypassRead: true })
    );
    expect(await refreshSourceErrorAdapter.extractFormFields(target)).toEqual({
      status: 'source_error',
    });

    // Next normal turn still hits preserved warm entry
    const afterSourceErrorAdapter = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    expect(await afterSourceErrorAdapter.extractFormFields(target)).toEqual(warmOutcome);
    expect(inner.extractFormFields).toHaveBeenCalledTimes(2);

    // Refresh turn throwing error also preserves warm entry
    const refreshThrowAdapter = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice', bypassRead: true })
    );
    await expect(refreshThrowAdapter.extractFormFields(target)).rejects.toThrow(
      'Transient Drive 502'
    );

    const afterThrowAdapter = new CachingFormExtractorAdapter(
      inner,
      new CacheSession({ store, principalKey: 'user:alice' })
    );
    expect(await afterThrowAdapter.extractFormFields(target)).toEqual(warmOutcome);
    expect(inner.extractFormFields).toHaveBeenCalledTimes(3);
  });
});
