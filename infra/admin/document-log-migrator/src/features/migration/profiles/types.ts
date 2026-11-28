/**
 * Declarative specification for a supplementary legacy tab (e.g., FF&E `Tag List`)
 * joined against the primary log tab during inspection.
 */
export interface SecondarySourceProfile {
  tabNames: readonly string[];
  headerMappings: Readonly<Record<string, string>>;
  joinFieldKey: string;
  reconcileFieldKeys: readonly string[];
  optionSourceFieldMap?: Readonly<Record<string, string>>;
}

/**
 * Declarative legacy-to-DocumentLog migration profile for a DocumentType.
 */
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
  /**
   * Maps DocumentField keys (e.g., 'contact', 'vendor') to optionSource keys (e.g., 'contacts', 'vendors').
   */
  optionSourceFieldMap: Readonly<Record<string, string>>;
  secondarySources?: readonly SecondarySourceProfile[];
}
