import {
  DocumentTemplateError,
  type ResolvedDocumentTemplate,
  type TemplateRegistryPort,
} from '../ports';

export const REDACTED_TEMPLATE_ID_PLACEHOLDER = '[REDACTED_TEMPLATE_ID]';

const DRIVE_FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/;

/**
 * Checks whether a value is a plausible Google Drive file ID rather than
 * a sentinel string (`"null"`, `"undefined"`), URL, or truncated placeholder.
 */
export function isValidDriveFileId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'undefined') {
    return false;
  }
  return DRIVE_FILE_ID_PATTERN.test(trimmed);
}

/**
 * Redacts all occurrences of a confidential template Drive file ID from a message.
 */
export function redactTemplateId(message: string, secretId?: string): string {
  if (!message || !secretId || !message.includes(secretId)) {
    return message;
  }
  return message.split(secretId).join(REDACTED_TEMPLATE_ID_PLACEHOLDER);
}

export interface EnvTemplateRegistryAdapterDeps {
  getTemplatesConfig: () => Promise<Record<string, string> | undefined>;
  readEnvVar?: ((envVarName: string) => string | undefined) | undefined;
}

/**
 * Resolves logical `DocumentTemplate` keys via `Manifest.configuration.templates`
 * to runtime environment variable values, keeping confidential Drive IDs out of
 * source control, execution contexts, errors, and logs.
 */
export class EnvTemplateRegistryAdapter implements TemplateRegistryPort {
  private readonly knownSecrets = new Set<string>();
  private cachedTemplatesConfig: Readonly<Record<string, string>> | undefined;
  private initialized = false;
  private initPromise: Promise<void> | undefined;

  constructor(private readonly deps: EnvTemplateRegistryAdapterDeps) {}

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (!this.initPromise) {
      this.initPromise = this.loadTemplatesConfig().then(
        () => {
          this.initialized = true;
        },
        (err) => {
          this.initPromise = undefined;
          throw err;
        }
      );
    }
    await this.initPromise;
  }

  private async loadTemplatesConfig(): Promise<void> {
    const config = await this.deps.getTemplatesConfig();
    this.cachedTemplatesConfig = config ? Object.freeze({ ...config }) : undefined;
  }

  private readEnv(envVarName: string): string | undefined {
    if (this.deps.readEnvVar) {
      return this.deps.readEnvVar(envVarName);
    }
    return process.env[envVarName];
  }

  async resolveTemplate(templateKey: string): Promise<ResolvedDocumentTemplate> {
    const normalizedKey = templateKey.trim();
    if (normalizedKey.length === 0) {
      throw new DocumentTemplateError('DocumentTemplate key must be a non-empty string.', {
        templateKey,
      });
    }

    await this.initialize();

    const envVarName = this.cachedTemplatesConfig?.[normalizedKey]?.trim();
    if (!envVarName) {
      throw new DocumentTemplateError(
        `Unknown DocumentTemplate key "${normalizedKey}": not declared in Manifest configuration.templates.`,
        { templateKey: normalizedKey }
      );
    }

    const rawValue = this.readEnv(envVarName);
    const fileId = rawValue?.trim();
    if (!fileId) {
      throw new DocumentTemplateError(
        `DocumentTemplate "${normalizedKey}" is not configured: environment variable "${envVarName}" is missing or empty.`,
        { templateKey: normalizedKey }
      );
    }

    if (!isValidDriveFileId(fileId)) {
      throw new DocumentTemplateError(
        `DocumentTemplate "${normalizedKey}" has an invalid Drive file ID in environment variable "${envVarName}".`,
        { templateKey: normalizedKey }
      );
    }

    this.knownSecrets.add(fileId);
    return {
      templateKey: normalizedKey,
      fileId,
      envVarName,
    };
  }

  redactSecrets(message: string): string {
    if (!message) {
      return message;
    }

    const secretsToRedact = new Set<string>(this.knownSecrets);
    if (this.cachedTemplatesConfig) {
      for (const envVarName of Object.values(this.cachedTemplatesConfig)) {
        const trimmedName = envVarName.trim();
        if (trimmedName.length === 0) {
          continue;
        }
        const val = this.readEnv(trimmedName)?.trim();
        if (val) {
          secretsToRedact.add(val);
        }
      }
    }

    let redacted = message;
    const sortedSecrets = Array.from(secretsToRedact).sort((a, b) => b.length - a.length);
    for (const secret of sortedSecrets) {
      redacted = redactTemplateId(redacted, secret);
    }
    return redacted;
  }
}
