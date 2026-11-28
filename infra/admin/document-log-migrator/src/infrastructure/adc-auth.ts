import { GoogleAuth } from 'google-auth-library';

export const MIGRATOR_ADC_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
] as const;

/**
 * Resolves local Application Default Credentials (ADC) for the admin CLI.
 */
export function createAdcAuth(scopes: readonly string[] = MIGRATOR_ADC_SCOPES): GoogleAuth {
  return new GoogleAuth({
    scopes: [...scopes],
  });
}
