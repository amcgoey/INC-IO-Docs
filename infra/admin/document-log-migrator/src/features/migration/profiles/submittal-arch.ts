export interface MigrationProfile {
  documentTypeKey: string;
  primaryTabNames: readonly string[];
  viewTabPrefix: string;
  ignoredHeaderPrefixes: readonly string[];
  ignoredHeaderNames: readonly string[];
  /**
   * Maps normalized (lowercase trimmed) legacy header names to DocumentField keys (or 'link' for the file link column).
   */
  headerMappings: Readonly<Record<string, string>>;
  linkFieldKey: string;
  aliasSourceKeys: readonly string[];
}

export const SUBMITTAL_ARCH_PROFILE: MigrationProfile = {
  documentTypeKey: 'submittal-arch',
  primaryTabNames: ['Log', 'Submittal Arch'],
  viewTabPrefix: 'Log - ',
  ignoredHeaderPrefixes: ['calc '],
  ignoredHeaderNames: ['contact history'],
  headerMappings: {
    status: 'status',
    section: 'section',
    'csi section': 'section',
    number: 'number',
    'submittal no': 'number',
    'submittal no.': 'number',
    'submittal number': 'number',
    revision: 'revision',
    rev: 'revision',
    title: 'title',
    description: 'title',
    date: 'date',
    contact: 'contact',
    'submitted by': 'contact',
    'to/from': 'contact',
    action: 'action',
    notes: 'notes',
    comments: 'notes',
    link: 'link',
    'calc link': 'link',
  },
  linkFieldKey: 'link',
  aliasSourceKeys: ['contacts'],
};

const PROFILE_REGISTRY: ReadonlyMap<string, MigrationProfile> = new Map([
  [SUBMITTAL_ARCH_PROFILE.documentTypeKey, SUBMITTAL_ARCH_PROFILE],
]);

export function getMigrationProfile(documentTypeKey: string): MigrationProfile {
  const profile = PROFILE_REGISTRY.get(documentTypeKey);
  if (!profile) {
    throw new Error(`Unsupported documentTypeKey for migration: "${documentTypeKey}"`);
  }
  return profile;
}
