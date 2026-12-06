import type { ParsedPickerQuery, PickerHost } from './types.js';

const CONTEXT_KEY_PATTERN = /^(drive:homepage|drive:items:.+|gmail:message:.+)$/;

export type QueryParseResult =
  | { readonly ok: true; readonly query: ParsedPickerQuery }
  | { readonly ok: false; readonly error: string };

export interface HostCopy {
  readonly title: string;
  readonly subtitle: string;
  readonly ctaLabel: string;
}

/**
 * Parses and validates URL query parameters for the Picker overlay.
 */
export function parsePickerQuery(search: string): QueryParseResult {
  const params = new URLSearchParams(search);
  const rawContextKey = params.get('contextKey')?.trim() ?? '';

  if (!rawContextKey || /[\r\n]/.test(rawContextKey) || !CONTEXT_KEY_PATTERN.test(rawContextKey)) {
    return {
      ok: false,
      error: 'Invalid or missing contextKey query parameter. Close this window and reopen from the add-on.',
    };
  }

  const rawLoginHint = params.get('loginHint')?.trim();
  const rawHost = params.get('host')?.trim();
  const host: PickerHost | undefined =
    rawHost === 'drive' || rawHost === 'gmail' ? rawHost : undefined;

  return {
    ok: true,
    query: {
      contextKey: rawContextKey,
      loginHint: rawLoginHint && rawLoginHint.length > 0 ? rawLoginHint : undefined,
      host,
    },
  };
}

/**
 * Returns host-specific UI copy for Drive, Gmail, or default Workspace Add-on launches.
 */
export function getHostCopy(host: PickerHost | undefined): HostCopy {
  if (host === 'drive') {
    return {
      title: 'INC-IO Docs Picker',
      subtitle: 'Select files from Google Drive or upload local files to file into your project.',
      ctaLabel: 'Open Google Picker',
    };
  }

  if (host === 'gmail') {
    return {
      title: 'INC-IO Docs Picker',
      subtitle: 'Select files from Google Drive or upload local files for this Gmail message.',
      ctaLabel: 'Open Google Picker',
    };
  }

  return {
    title: 'INC-IO Docs Picker',
    subtitle: 'Select files from Google Drive or upload local files from your computer.',
    ctaLabel: 'Open Google Picker',
  };
}
