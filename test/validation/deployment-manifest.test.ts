import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import {
  generateDeploymentManifest,
  DeploymentManifestSchema,
  DEFAULT_DEV_LOGO_URL,
  DEFAULT_PROD_LOGO_URL,
  type DeploymentManifest,
} from '../../infra/deployment-manifest';

describe('Google Workspace Add-on Deployment Manifest Generator', () => {
  const templatePath = path.resolve(__dirname, '../../infra/deployment.template.json');
  const templateContent = fs.readFileSync(templatePath, 'utf8');

  it('renders committed template for dev environment with correct name and triggers', () => {
    const { manifest, json } = generateDeploymentManifest({
      templateContent,
      serviceUrl: 'https://service-dev.run.app',
      pickerUrl: 'https://picker-dev.run.app',
      environment: 'dev',
    });

    expect(manifest.addOns.common.name).toBe('INC-IO Docs (Dev)');
    expect(manifest.addOns.common.logoUrl).toBe(DEFAULT_DEV_LOGO_URL);
    expect(manifest.addOns.common.openLinkUrlPrefixes).toEqual(['https://picker-dev.run.app/']);
    expect(manifest.addOns.common.homepageTrigger?.runFunction).toBe(
      'https://service-dev.run.app/workspace/homepage'
    );
    expect(manifest.addOns.drive?.homepageTrigger?.runFunction).toBe(
      'https://service-dev.run.app/workspace/homepage'
    );
    expect(manifest.addOns.drive?.onItemsSelectedTrigger?.runFunction).toBe(
      'https://service-dev.run.app/workspace/drive-items-selected'
    );
    expect(manifest.addOns.gmail?.contextualTriggers?.[0]?.onTriggerFunction).toBe(
      'https://service-dev.run.app/workspace/gmail-contextual'
    );

    // Schema validation
    expect(Value.Check(DeploymentManifestSchema, manifest)).toBe(true);

    // String JSON parsed matches manifest
    expect(JSON.parse(json)).toEqual(manifest);
  });

  it('renders committed template for prod environment with production name', () => {
    const { manifest } = generateDeploymentManifest({
      templateContent,
      serviceUrl: 'https://service-prod.run.app',
      pickerUrl: 'https://picker-prod.run.app',
      environment: 'prod',
    });

    expect(manifest.addOns.common.name).toBe('INC-IO Docs');
    expect(manifest.addOns.common.logoUrl).toBe(DEFAULT_PROD_LOGO_URL);
    expect(manifest.addOns.common.openLinkUrlPrefixes).toEqual(['https://picker-prod.run.app/']);
    expect(Value.Check(DeploymentManifestSchema, manifest)).toBe(true);
  });

  it('resolves custom logoUrl override regardless of environment', () => {
    const customUrl = 'https://custom.cdn.com/assets/logo.png';
    const { manifest } = generateDeploymentManifest({
      templateContent,
      serviceUrl: 'https://service-dev.run.app',
      pickerUrl: 'https://picker-dev.run.app',
      environment: 'dev',
      logoUrl: customUrl,
    });

    expect(manifest.addOns.common.logoUrl).toBe(customUrl);
  });

  it('appends logoVersion cache-buster query parameter to logoUrl', () => {
    const { manifest: devManifest } = generateDeploymentManifest({
      templateContent,
      serviceUrl: 'https://service-dev.run.app',
      pickerUrl: 'https://picker-dev.run.app',
      environment: 'dev',
      logoVersion: 'abc1234',
    });
    expect(devManifest.addOns.common.logoUrl).toBe(`${DEFAULT_DEV_LOGO_URL}?v=abc1234`);

    const { manifest: queryManifest } = generateDeploymentManifest({
      templateContent,
      serviceUrl: 'https://service-dev.run.app',
      pickerUrl: 'https://picker-dev.run.app',
      environment: 'dev',
      logoUrl: 'https://custom.cdn.com/logo.png?token=secret',
      logoVersion: 'v1.2.3',
    });
    expect(queryManifest.addOns.common.logoUrl).toBe(
      'https://custom.cdn.com/logo.png?token=secret&v=v1.2.3'
    );
  });

  it('retains the exact 5 OAuth scopes with zero additions', () => {
    const expectedScopes = [
      'https://www.googleapis.com/auth/drive',
      'https://www.googleapis.com/auth/drive.addons.metadata.readonly',
      'https://www.googleapis.com/auth/gmail.addons.execute',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/userinfo.email',
    ];

    const parsedTemplate = JSON.parse(templateContent) as { oauthScopes: string[] };
    expect(parsedTemplate.oauthScopes).toEqual(expectedScopes);
    expect(parsedTemplate.oauthScopes).toHaveLength(5);

    const { manifest } = generateDeploymentManifest({
      templateContent,
      serviceUrl: 'https://service.run.app',
      pickerUrl: 'https://picker.run.app',
      environment: 'dev',
    });

    expect(manifest.oauthScopes).toEqual(expectedScopes);
    expect(manifest.oauthScopes).toHaveLength(5);
  });

  it('allows addOnName override regardless of environment', () => {
    const { manifest } = generateDeploymentManifest({
      templateContent,
      serviceUrl: 'https://service-dev.run.app',
      pickerUrl: 'https://picker-dev.run.app',
      environment: 'dev',
      addOnName: 'Custom Addon Title',
    });

    expect(manifest.addOns.common.name).toBe('Custom Addon Title');
  });

  it('normalizes trailing slashes and whitespace on serviceUrl and pickerUrl without double slashes', () => {
    const { manifest } = generateDeploymentManifest({
      templateContent,
      serviceUrl: '   https://service-dev.run.app///   ',
      pickerUrl: '   https://picker-dev.run.app///   ',
      environment: 'dev',
    });

    expect(manifest.addOns.common.openLinkUrlPrefixes).toEqual(['https://picker-dev.run.app/']);
    expect(manifest.addOns.common.homepageTrigger?.runFunction).toBe(
      'https://service-dev.run.app/workspace/homepage'
    );
    expect(manifest.addOns.drive?.onItemsSelectedTrigger?.runFunction).toBe(
      'https://service-dev.run.app/workspace/drive-items-selected'
    );
    expect(manifest.addOns.gmail?.contextualTriggers?.[0]?.onTriggerFunction).toBe(
      'https://service-dev.run.app/workspace/gmail-contextual'
    );
  });

  it('fails fast if serviceUrl is not HTTPS or empty', () => {
    expect(() =>
      generateDeploymentManifest({
        templateContent,
        serviceUrl: 'http://service-dev.run.app',
        pickerUrl: 'https://picker-dev.run.app',
        environment: 'dev',
      })
    ).toThrow(/HTTPS/i);

    expect(() =>
      generateDeploymentManifest({
        templateContent,
        serviceUrl: '   ',
        pickerUrl: 'https://picker-dev.run.app',
        environment: 'dev',
      })
    ).toThrow(/HTTPS/i);

    expect(() =>
      generateDeploymentManifest({
        templateContent,
        serviceUrl: 'ftp://service.com',
        pickerUrl: 'https://picker-dev.run.app',
        environment: 'dev',
      })
    ).toThrow(/HTTPS/i);
  });

  it('fails fast if pickerUrl is not HTTPS or empty', () => {
    expect(() =>
      generateDeploymentManifest({
        templateContent,
        serviceUrl: 'https://service-dev.run.app',
        pickerUrl: 'http://picker-dev.run.app',
        environment: 'dev',
      })
    ).toThrow(/HTTPS/i);

    expect(() =>
      generateDeploymentManifest({
        templateContent,
        serviceUrl: 'https://service-dev.run.app',
        pickerUrl: '   ',
        environment: 'dev',
      })
    ).toThrow(/HTTPS/i);

    expect(() =>
      generateDeploymentManifest({
        templateContent,
        serviceUrl: 'https://service-dev.run.app',
        pickerUrl: 'ftp://picker.com',
        environment: 'dev',
      })
    ).toThrow(/HTTPS/i);
  });

  it('fails fast if unresolved placeholder tokens remain in template', () => {
    const invalidTemplate = templateContent.replace(
      '"name": "{{ADDON_NAME}}"',
      '"name": "{{ADDON_NAME}}", "unknown": "{{UNRESOLVED_TOKEN}}"'
    );

    expect(() =>
      generateDeploymentManifest({
        templateContent: invalidTemplate,
        serviceUrl: 'https://service.run.app',
        pickerUrl: 'https://picker.run.app',
        environment: 'dev',
      })
    ).toThrow(/UNRESOLVED_TOKEN/i);
  });

  it('fails fast if template contains invalid JSON', () => {
    expect(() =>
      generateDeploymentManifest({
        templateContent: '{ invalid json {{BASE_URL}} }',
        serviceUrl: 'https://service.run.app',
        pickerUrl: 'https://picker.run.app',
        environment: 'dev',
      })
    ).toThrow(/JSON/i);
  });

  it('fails fast if rendered manifest fails schema validation (non-https logoUrl, triggers, or openLinkUrlPrefixes)', () => {
    expect(() =>
      generateDeploymentManifest({
        templateContent,
        serviceUrl: 'https://service.run.app',
        pickerUrl: 'https://picker.run.app',
        environment: 'dev',
        logoUrl: 'http://insecure.com/logo.png',
      })
    ).toThrow(/validation failed/i);

    expect(
      Value.Check(DeploymentManifestSchema, {
        oauthScopes: ['https://www.googleapis.com/auth/drive'],
        addOns: {
          common: {
            name: 'INC-IO Docs',
            logoUrl: DEFAULT_PROD_LOGO_URL,
          },
        },
      })
    ).toBe(false);

    expect(
      Value.Check(DeploymentManifestSchema, {
        oauthScopes: ['https://www.googleapis.com/auth/drive'],
        addOns: {
          common: {
            name: 'INC-IO Docs',
            logoUrl: DEFAULT_PROD_LOGO_URL,
            openLinkUrlPrefixes: ['http://insecure-picker.run.app/'],
          },
        },
      })
    ).toBe(false);
  });

  it('CLI writes validated deployment manifest encoded as UTF-8 without BOM', () => {
    const tmpDir = path.resolve(__dirname, '../../scratch/test-manifest-output');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpOutput = path.resolve(tmpDir, 'deployment.cli.json');

    try {
      const tsxCli = require.resolve('tsx/cli');
      execFileSync(
        process.execPath,
        [
          tsxCli,
          'infra/generate-deployment-manifest.ts',
          '--service-url',
          'https://cli-test.run.app',
          '--picker-url',
          'https://picker-cli-test.run.app/',
          '--environment',
          'dev',
          '--template',
          templatePath,
          '--output',
          tmpOutput,
        ],
        {
          cwd: path.resolve(__dirname, '../..'),
          encoding: 'utf8',
        }
      );

      expect(fs.existsSync(tmpOutput)).toBe(true);

      const buffer = fs.readFileSync(tmpOutput);
      // Verify no UTF-8 BOM (0xEF, 0xBB, 0xBF)
      expect(buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf).toBe(false);

      const parsed = JSON.parse(buffer.toString('utf8')) as DeploymentManifest;
      expect(parsed.addOns.common.name).toBe('INC-IO Docs (Dev)');
      expect(parsed.addOns.common.logoUrl).toBe(DEFAULT_DEV_LOGO_URL);
      expect(parsed.addOns.common.openLinkUrlPrefixes).toEqual(['https://picker-cli-test.run.app/']);
      expect(parsed.addOns.common.homepageTrigger?.runFunction).toBe(
        'https://cli-test.run.app/workspace/homepage'
      );
      expect(Value.Check(DeploymentManifestSchema, parsed)).toBe(true);
    } finally {
      if (fs.existsSync(tmpOutput)) {
        fs.unlinkSync(tmpOutput);
      }
    }
  });

  it('CLI accepts --logo-url and --logo-version overrides', () => {
    const tmpDir = path.resolve(__dirname, '../../scratch/test-manifest-output');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpOutput = path.resolve(tmpDir, 'deployment.custom-logo.json');

    try {
      const tsxCli = require.resolve('tsx/cli');
      execFileSync(
        process.execPath,
        [
          tsxCli,
          'infra/generate-deployment-manifest.ts',
          '--service-url',
          'https://cli-test.run.app',
          '--picker-url',
          'https://picker-cli-test.run.app',
          '--environment',
          'prod',
          '--template',
          templatePath,
          '--output',
          tmpOutput,
          '--logo-url',
          'https://cdn.example.com/custom.png',
          '--logo-version',
          'sha-1234567',
        ],
        {
          cwd: path.resolve(__dirname, '../..'),
          encoding: 'utf8',
        }
      );

      expect(fs.existsSync(tmpOutput)).toBe(true);

      const buffer = fs.readFileSync(tmpOutput);
      const parsed = JSON.parse(buffer.toString('utf8')) as DeploymentManifest;
      expect(parsed.addOns.common.name).toBe('INC-IO Docs');
      expect(parsed.addOns.common.logoUrl).toBe('https://cdn.example.com/custom.png?v=sha-1234567');
      expect(Value.Check(DeploymentManifestSchema, parsed)).toBe(true);
    } finally {
      if (fs.existsSync(tmpOutput)) {
        fs.unlinkSync(tmpOutput);
      }
    }
  });

  it('CLI fails fast when --picker-url is omitted', () => {
    const tsxCli = require.resolve('tsx/cli');
    expect(() =>
      execFileSync(
        process.execPath,
        [
          tsxCli,
          'infra/generate-deployment-manifest.ts',
          '--service-url',
          'https://cli-test.run.app',
          '--environment',
          'dev',
          '--template',
          templatePath,
        ],
        {
          cwd: path.resolve(__dirname, '../..'),
          encoding: 'utf8',
          stdio: 'pipe',
        }
      )
    ).toThrow(/Missing required option "--picker-url"/);
  });

  it('.env.example documents PICKER_URL and PICKER_ENV', () => {
    const envExamplePath = path.resolve(__dirname, '../../.env.example');
    const envExample = fs.readFileSync(envExamplePath, 'utf8');
    expect(envExample).toMatch(/^PICKER_URL=/m);
    expect(envExample).toMatch(/^PICKER_ENV=/m);
  });

  it('tunnel.ps1 has no hardcoded Picker URLs and resolves -PickerUrl -> $env:PICKER_URL -> .env', () => {
    const tunnelScriptPath = path.resolve(__dirname, '../../infra/tunnel.ps1');
    const tunnelScript = fs.readFileSync(tunnelScriptPath, 'utf8');

    expect(tunnelScript).not.toMatch(/\.run\.app/i);
    expect(tunnelScript).toContain('--picker-url');

    const psShell = process.platform === 'win32' ? 'powershell' : 'pwsh';
    const minimalPath =
      process.platform === 'win32'
        ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0;${process.env.SystemRoot ?? 'C:\\Windows'}\\System32`
        : '/usr/local/bin:/usr/bin:/bin';
    const tmpDir = path.resolve(__dirname, '../../scratch/test-tunnel-env');
    fs.mkdirSync(tmpDir, { recursive: true });
    const missingEnvFile = path.resolve(tmpDir, 'missing.env');
    const populatedEnvFile = path.resolve(tmpDir, 'populated.env');

    try {
      fs.writeFileSync(populatedEnvFile, 'PICKER_URL="https://picker-dotenv.example.com/"\n', 'utf8');

      // 1. Fails fast when unset across -PickerUrl, $env:PICKER_URL, and .env
      const failResult = spawnSync(
        psShell,
        ['-NoProfile', '-File', tunnelScriptPath, '-SkipInstall', '-EnvFile', missingEnvFile],
        {
          cwd: path.resolve(__dirname, '../..'),
          env: { ...process.env, PICKER_URL: '', PATH: minimalPath },
          encoding: 'utf8',
        }
      );
      expect(failResult.error).toBeUndefined();
      expect(failResult.status).not.toBe(0);
      const failOutput = `${failResult.stdout ?? ''}\n${failResult.stderr ?? ''}`;
      expect(failOutput).toMatch(/PICKER_URL/);
      expect(failOutput).toMatch(/-PickerUrl/);

      // 2. Resolves from .env when -PickerUrl and $env:PICKER_URL are unset
      const dotenvResult = spawnSync(
        psShell,
        ['-NoProfile', '-File', tunnelScriptPath, '-SkipInstall', '-EnvFile', populatedEnvFile],
        {
          cwd: path.resolve(__dirname, '../..'),
          env: { ...process.env, PICKER_URL: '', PATH: minimalPath },
          encoding: 'utf8',
        }
      );
      expect(dotenvResult.error).toBeUndefined();
      const dotenvOutput = `${dotenvResult.stdout ?? ''}\n${dotenvResult.stderr ?? ''}`;
      expect(dotenvOutput).toContain('https://picker-dotenv.example.com/');

      // 3. $env:PICKER_URL overrides .env
      const envResult = spawnSync(
        psShell,
        ['-NoProfile', '-File', tunnelScriptPath, '-SkipInstall', '-EnvFile', populatedEnvFile],
        {
          cwd: path.resolve(__dirname, '../..'),
          env: { ...process.env, PICKER_URL: 'https://picker-env.example.com', PATH: minimalPath },
          encoding: 'utf8',
        }
      );
      expect(envResult.error).toBeUndefined();
      const envOutput = `${envResult.stdout ?? ''}\n${envResult.stderr ?? ''}`;
      expect(envOutput).toContain('https://picker-env.example.com');

      // 4. -PickerUrl overrides $env:PICKER_URL and .env
      const paramResult = spawnSync(
        psShell,
        [
          '-NoProfile',
          '-File',
          tunnelScriptPath,
          '-PickerUrl',
          'https://picker-param.example.com',
          '-SkipInstall',
          '-EnvFile',
          populatedEnvFile,
        ],
        {
          cwd: path.resolve(__dirname, '../..'),
          env: { ...process.env, PICKER_URL: 'https://picker-env.example.com', PATH: minimalPath },
          encoding: 'utf8',
        }
      );
      expect(paramResult.error).toBeUndefined();
      const paramOutput = `${paramResult.stdout ?? ''}\n${paramResult.stderr ?? ''}`;
      expect(paramOutput).toContain('https://picker-param.example.com');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
