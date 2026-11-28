import { SUBMITTAL_ARCH_PROFILE } from './submittal-arch';
import { SUBMITTAL_FFE_PROFILE } from './submittal-ffe';
import type { MigrationProfile } from './types';

export type { MigrationProfile, SecondarySourceProfile } from './types';

const PROFILE_REGISTRY: ReadonlyMap<string, MigrationProfile> = new Map([
  [SUBMITTAL_ARCH_PROFILE.documentTypeKey, SUBMITTAL_ARCH_PROFILE],
  [SUBMITTAL_FFE_PROFILE.documentTypeKey, SUBMITTAL_FFE_PROFILE],
]);

/**
 * Looks up the declarative MigrationProfile for a given DocumentType key.
 */
export function getMigrationProfile(documentTypeKey: string): MigrationProfile {
  const profile = PROFILE_REGISTRY.get(documentTypeKey);
  if (!profile) {
    throw new Error(`Unsupported documentTypeKey for migration: "${documentTypeKey}"`);
  }
  return profile;
}
