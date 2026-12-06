import { describe, expect, it } from 'vitest';
import { getHostCopy, parsePickerQuery } from './query.js';

describe('parsePickerQuery', () => {
  it.each([
    'drive:homepage',
    'drive:items:file-123',
    'gmail:message:msg-abc-456',
  ])('accepts valid contextKey %s', (contextKey) => {
    const result = parsePickerQuery(`?contextKey=${encodeURIComponent(contextKey)}`);

    expect(result).toEqual({
      ok: true,
      query: {
        contextKey,
        loginHint: undefined,
        host: undefined,
      },
    });
  });

  it('extracts optional loginHint and host (drive | gmail)', () => {
    const result = parsePickerQuery(
      '?contextKey=gmail:message:m1&loginHint=user@example.com&host=gmail',
    );

    expect(result).toEqual({
      ok: true,
      query: {
        contextKey: 'gmail:message:m1',
        loginHint: 'user@example.com',
        host: 'gmail',
      },
    });
  });

  it('ignores blank loginHint and unrecognized host values', () => {
    const result = parsePickerQuery('?contextKey=drive:homepage&loginHint=%20%20&host=sheets');

    expect(result).toEqual({
      ok: true,
      query: {
        contextKey: 'drive:homepage',
        loginHint: undefined,
        host: undefined,
      },
    });
  });

  it.each([
    '',
    '?',
    '?loginHint=user@example.com',
    '?contextKey=',
    '?contextKey=drive:items:',
    '?contextKey=gmail:message:',
    '?contextKey=drive:unknown',
    '?contextKey=sheets:homepage',
    '?contextKey=drive:homepage%0Aextra',
  ])('rejects missing or invalid contextKey (%s)', (search) => {
    const result = parsePickerQuery(search);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('contextKey');
    }
  });
});

describe('getHostCopy', () => {
  it('returns Drive-specific copy when host is drive', () => {
    const copy = getHostCopy('drive');
    expect(copy.subtitle).toContain('Google Drive');
  });

  it('returns Gmail-specific copy when host is gmail', () => {
    const copy = getHostCopy('gmail');
    expect(copy.subtitle).toContain('Gmail');
  });

  it('returns default Workspace Add-on copy when host is omitted', () => {
    const copy = getHostCopy(undefined);
    expect(copy.ctaLabel).toBe('Open Google Picker');
    expect(copy.subtitle.length).toBeGreaterThan(0);
  });
});
