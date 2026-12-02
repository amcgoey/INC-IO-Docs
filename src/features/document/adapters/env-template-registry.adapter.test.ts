import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  EnvTemplateRegistryAdapter,
  REDACTED_TEMPLATE_ID_PLACEHOLDER,
  redactTemplateId,
} from './env-template-registry.adapter';
import { DocumentTemplateError } from '../ports';

describe('EnvTemplateRegistryAdapter (#379)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('resolves templateKey via configuration.templates to the runtime env var value without exposing the secret in errors', async () => {
    const confidentialTemplateId = 'synthetic-secret-template-id-987654';
    vi.stubEnv('SUBMITTAL_COVER_SHEET_TEMPLATE_ID', `  ${confidentialTemplateId}  `);

    const adapter = new EnvTemplateRegistryAdapter({
      getTemplatesConfig: async () => ({
        submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
      }),
    });

    const resolved = await adapter.resolveTemplate('submittalCoverSheet');
    expect(resolved).toEqual({
      templateKey: 'submittalCoverSheet',
      fileId: confidentialTemplateId,
      envVarName: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
    });

    const rawMessage = `Drive error fetching https://drive.google.com/file/d/${confidentialTemplateId}/view (${confidentialTemplateId})`;
    const redacted = adapter.redactSecrets(rawMessage);
    expect(redacted).not.toContain(confidentialTemplateId);
    expect(redacted).toContain('[REDACTED_TEMPLATE_ID]');
  });

  it('throws DocumentTemplateError when templateKey is undeclared or env var is missing/blank', async () => {
    const adapter = new EnvTemplateRegistryAdapter({
      getTemplatesConfig: async () => ({
        submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
      }),
    });

    await expect(adapter.resolveTemplate('unknownKey')).rejects.toThrow(DocumentTemplateError);
    await expect(adapter.resolveTemplate('unknownKey')).rejects.toThrow(/unknownKey/);

    vi.stubEnv('SUBMITTAL_COVER_SHEET_TEMPLATE_ID', '   ');
    await expect(adapter.resolveTemplate('submittalCoverSheet')).rejects.toThrow(
      DocumentTemplateError
    );
    await expect(adapter.resolveTemplate('submittalCoverSheet')).rejects.toThrow(
      /SUBMITTAL_COVER_SHEET_TEMPLATE_ID/
    );
  });

  it('rejects sentinel and malformed Drive file IDs without leaking the raw value', async () => {
    const adapter = new EnvTemplateRegistryAdapter({
      getTemplatesConfig: async () => ({
        submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
      }),
    });

    const invalidValues = [
      'null',
      'NULL',
      'undefined',
      'short-id',
      'https://drive.google.com/file/d/1HuC6itM4HozzKwN7xuJVpKJw5YxVv2-F/view',
    ];

    for (const invalidValue of invalidValues) {
      vi.stubEnv('SUBMITTAL_COVER_SHEET_TEMPLATE_ID', invalidValue);
      let caughtError: unknown;
      try {
        await adapter.resolveTemplate('submittalCoverSheet');
      } catch (err) {
        caughtError = err;
      }
      expect(caughtError).toBeInstanceOf(DocumentTemplateError);
      const message = caughtError instanceof Error ? caughtError.message : String(caughtError);
      expect(message).toContain('SUBMITTAL_COVER_SHEET_TEMPLATE_ID');
      expect(message).toContain('invalid Drive file ID');
      expect(message).not.toContain(invalidValue);
    }
  });

  it('redactTemplateId replaces all occurrences of a secretId and leaves messages unchanged when secretId is absent or empty', () => {
    const confidentialTemplateId = 'synthetic-template-id-abc';
    expect(
      redactTemplateId(
        `Error for ${confidentialTemplateId} and ${confidentialTemplateId}`,
        confidentialTemplateId
      )
    ).toBe(
      `Error for ${REDACTED_TEMPLATE_ID_PLACEHOLDER} and ${REDACTED_TEMPLATE_ID_PLACEHOLDER}`
    );
    expect(redactTemplateId('Unchanged message', confidentialTemplateId)).toBe('Unchanged message');
    expect(redactTemplateId('Unchanged message', undefined)).toBe('Unchanged message');
    expect(redactTemplateId('Unchanged message', '')).toBe('Unchanged message');
  });

  it('initialize() is idempotent, concurrency-safe, retries on failure, and keeps runtime env lookup live', async () => {
    let shouldFail = true;
    const getTemplatesConfig = vi.fn(async () => {
      if (shouldFail) {
        throw new Error('transient config error');
      }
      return {
        submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
      };
    });

    const adapter = new EnvTemplateRegistryAdapter({ getTemplatesConfig });

    await expect(adapter.initialize()).rejects.toThrow(/transient config error/);
    expect(getTemplatesConfig).toHaveBeenCalledTimes(1);

    shouldFail = false;
    await Promise.all([adapter.initialize(), adapter.initialize()]);
    await adapter.initialize();
    expect(getTemplatesConfig).toHaveBeenCalledTimes(2);

    const firstId = 'synthetic-secret-template-id-first';
    vi.stubEnv('SUBMITTAL_COVER_SHEET_TEMPLATE_ID', firstId);
    expect(adapter.redactSecrets(`Failed loading ${firstId}`)).toBe(
      `Failed loading ${REDACTED_TEMPLATE_ID_PLACEHOLDER}`
    );

    const firstResolved = await adapter.resolveTemplate('submittalCoverSheet');
    expect(firstResolved.fileId).toBe(firstId);
    expect(getTemplatesConfig).toHaveBeenCalledTimes(2);

    const updatedId = 'synthetic-secret-template-id-second';
    vi.stubEnv('SUBMITTAL_COVER_SHEET_TEMPLATE_ID', updatedId);

    const secondResolved = await adapter.resolveTemplate('submittalCoverSheet');
    expect(secondResolved.fileId).toBe(updatedId);
    expect(getTemplatesConfig).toHaveBeenCalledTimes(2);
    expect(adapter.redactSecrets(`Failed loading ${updatedId}`)).toBe(
      `Failed loading ${REDACTED_TEMPLATE_ID_PLACEHOLDER}`
    );
  });

  it('lazily hydrates templatesConfig on resolveTemplate() when initialize() was not called beforehand', async () => {
    const confidentialTemplateId = 'synthetic-secret-template-id-lazy';
    vi.stubEnv('SUBMITTAL_COVER_SHEET_TEMPLATE_ID', confidentialTemplateId);

    const getTemplatesConfig = vi.fn(async () => ({
      submittalCoverSheet: 'SUBMITTAL_COVER_SHEET_TEMPLATE_ID',
    }));

    const adapter = new EnvTemplateRegistryAdapter({ getTemplatesConfig });

    const first = await adapter.resolveTemplate('submittalCoverSheet');
    const second = await adapter.resolveTemplate('submittalCoverSheet');

    expect(first.fileId).toBe(confidentialTemplateId);
    expect(second.fileId).toBe(confidentialTemplateId);
    expect(getTemplatesConfig).toHaveBeenCalledTimes(1);
  });
});
