import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { LiveTestHarness } from './live-test-harness';
import { isValidDriveFileId } from '../../src/features/document/adapters/env-template-registry.adapter';

LiveTestHarness.auth.loadEnvIfPresent();

interface ManifestTemplatesShape {
  configuration?: {
    templates?: Record<string, string>;
  };
}

function loadManifestTemplates(): Array<[string, string]> {
  const manifestPath = path.resolve(__dirname, '..', '..', 'assets', 'manifest.json');
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManifestTemplatesShape;
  return Object.entries(parsed.configuration?.templates ?? {});
}

const HAS_CREDENTIALS = LiveTestHarness.auth.hasLiveGoogleCredentials();

describe.skipIf(!HAS_CREDENTIALS)(
  'Live DocumentTemplate Existence & Readability Verification',
  () => {
    const templateEntries = loadManifestTemplates();

    beforeAll(() => {
      if (templateEntries.length === 0) {
        throw new Error('Expected at least one template entry in assets/manifest.json');
      }
    });

    it.each(templateEntries)(
      'verifies template "%s" (%s) exists and is readable in Google Drive',
      async (_templateKey, envVarName) => {
        const fileId = process.env[envVarName]?.trim();
        expect(fileId, `Environment variable ${envVarName} must be set`).toBeTruthy();
        expect(
          isValidDriveFileId(fileId!),
          `Environment variable ${envVarName} must be a valid Drive file ID`
        ).toBe(true);

        const driveClient = await LiveTestHarness.clients.createLiveDriveClient();
        const fileMeta = await driveClient.getFile(fileId!);

        expect(fileMeta.id).toBe(fileId);
        expect(fileMeta.name).toBeTruthy();
        expect(fileMeta.mimeType).toBeTruthy();
      }
    );
  }
);
