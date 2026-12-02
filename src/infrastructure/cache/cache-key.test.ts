import { describe, it, expect } from 'vitest';
import { buildCacheKey } from './cache-key';

describe('buildCacheKey', () => {
  it('joins encoded namespace and parts with colons', () => {
    expect(buildCacheKey('document-space', ['projects', 'drive-1'])).toBe(
      'document-space:projects:drive-1'
    );
  });

  it('prevents collisions when segments contain colons or special characters', () => {
    const keyA = buildCacheKey('ns', ['a:b', 'c']);
    const keyB = buildCacheKey('ns', ['a', 'b:c']);
    expect(keyA).toBe('ns:a%3Ab:c');
    expect(keyB).toBe('ns:a:b%3Ac');
    expect(keyA).not.toBe(keyB);
  });

  it('encodes namespace and handles empty or numeric/boolean parts', () => {
    expect(buildCacheKey('ns:1', ['x/y', 42, true, ''])).toBe(
      'ns%3A1:x%2Fy:42:true:'
    );
  });

  it('handles empty parts array', () => {
    expect(buildCacheKey('only-ns', [])).toBe('only-ns');
  });
});
