import { execFileSync } from 'node:child_process';
import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

export const CloudRunConditionSchema = Type.Object({
  type: Type.String({ minLength: 1 }),
  status: Type.Optional(Type.String()),
  reason: Type.Optional(Type.String()),
  message: Type.Optional(Type.String()),
});

export const CloudRunEnvVarSchema = Type.Object({
  name: Type.String({ minLength: 1 }),
  value: Type.Optional(Type.String()),
});

export const CloudRunContainerSchema = Type.Object({
  env: Type.Optional(Type.Array(CloudRunEnvVarSchema)),
});

export const CloudRunServiceDescriptorSchema = Type.Object({
  uri: Type.Optional(Type.String()),
  latestReadyRevisionName: Type.Optional(Type.String()),
  latestCreatedRevisionName: Type.Optional(Type.String()),
  conditions: Type.Optional(Type.Array(CloudRunConditionSchema)),
  template: Type.Optional(
    Type.Object({
      containers: Type.Optional(Type.Array(CloudRunContainerSchema)),
    })
  ),
  spec: Type.Optional(
    Type.Object({
      template: Type.Optional(
        Type.Object({
          spec: Type.Optional(
            Type.Object({
              containers: Type.Optional(Type.Array(CloudRunContainerSchema)),
            })
          ),
        })
      ),
    })
  ),
  status: Type.Optional(
    Type.Object({
      url: Type.Optional(Type.String()),
      address: Type.Optional(
        Type.Object({
          url: Type.Optional(Type.String()),
        })
      ),
      latestReadyRevisionName: Type.Optional(Type.String()),
      latestCreatedRevisionName: Type.Optional(Type.String()),
      conditions: Type.Optional(Type.Array(CloudRunConditionSchema)),
    })
  ),
});

export const WorkspaceAddonDeploymentDescriptorSchema = Type.Object({
  name: Type.Optional(Type.String()),
  addOns: Type.Optional(
    Type.Object({
      common: Type.Optional(
        Type.Object({
          homepageTrigger: Type.Optional(
            Type.Object({
              runFunction: Type.Optional(Type.String()),
            })
          ),
          openLinkUrlPrefixes: Type.Optional(Type.Array(Type.String())),
        })
      ),
    })
  ),
});

export const WorkspaceCardActionNavigationSchema = Type.Object({
  action: Type.Object({
    navigations: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1 }),
  }),
});

export const WorkspaceCardRenderActionsSchema = Type.Object({
  renderActions: Type.Record(Type.String(), Type.Unknown()),
});

export const WorkspaceCardResponseSchema = Type.Union([
  WorkspaceCardActionNavigationSchema,
  WorkspaceCardRenderActionsSchema,
]);

const PickerConfigSchema = Type.Object({
  env: Type.Union([Type.Literal('dev'), Type.Literal('prod')]),
  clientId: Type.String({ minLength: 1 }),
  apiKey: Type.String({ minLength: 1 }),
  appId: Type.String({ minLength: 1 }),
});

export interface HttpProbeResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
}

export interface DeploymentReadinessPort {
  describeCloudRunService(params: {
    serviceName: string;
    region: string;
    projectId: string;
  }): Promise<unknown>;
  describeWorkspaceAddonDeployment(params: {
    repoName: string;
    projectId: string;
  }): Promise<unknown>;
  postWorkspaceHomepage(params: {
    url: string;
    authorizationBearer?: string | undefined;
  }): Promise<HttpProbeResponse>;
  getHttp(params: { url: string }): Promise<HttpProbeResponse>;
  log?: ((message: string) => void) | undefined;
}

export interface VerifyDeploymentReadinessOptions {
  serviceUrl: string;
  serviceName: string;
  region: string;
  projectId: string;
  repoName: string;
  oidcBearerCredential: string;
  requiredTemplateEnvVars?: string[] | undefined;
  pickerUrl?: string | undefined;
}

const DRIVE_FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/;

function isValidDriveFileId(value: string): boolean {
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

export interface VerifyDeploymentReadinessResult {
  readyRevisionName: string;
  serviceUri: string;
  homepageTriggerUrl: string;
  unauthenticatedStatusCode: number;
  authenticatedStatusCode: number;
  pickerIndexStatusCode?: number | undefined;
  pickerConfigStatusCode?: number | undefined;
}

function normalizeHttpsUrl(url: string, fieldName: string): string {
  const normalized = url.trim().replace(/\/+$/, '');
  if (!normalized.startsWith('https://')) {
    throw new Error(
      `${fieldName} must be a valid HTTPS URL starting with "https://", received: "${url}"`
    );
  }
  return normalized;
}

/**
 * Deep module that verifies post-deployment readiness across all control-plane and HTTP checks:
 * 1. Cloud Run revision readiness (URI match, latestReady === latestCreated, Ready === True)
 * 2. Google Workspace Add-on deployment homepageTrigger (and optional openLinkUrlPrefixes) alignment
 * 3. Cloud Run IAM privacy check (unauthenticated POST rejected with 401 or 403)
 * 4. Live container & Workspace Addon execution check (OIDC-authenticated POST returns 200 + Card JSON)
 * 5. Optional Picker service GET / check (200, COOP/COEP absent, CSP present)
 * 6. Optional Picker service GET /config.json check (200, Cache-Control: no-store, valid config JSON)
 */
export async function verifyDeploymentReadiness(
  options: VerifyDeploymentReadinessOptions,
  port: DeploymentReadinessPort
): Promise<VerifyDeploymentReadinessResult> {
  const log = port.log ?? ((msg: string) => console.log(msg));
  const expectedUrl = normalizeHttpsUrl(options.serviceUrl, 'serviceUrl');
  const expectedPickerUrl =
    options.pickerUrl !== undefined
      ? normalizeHttpsUrl(options.pickerUrl, 'pickerUrl')
      : undefined;

  // Check 1: Cloud Run Revision Readiness
  log('==> Check 1: Cloud Run Revision Readiness');
  let rawCloudRun: unknown;
  try {
    rawCloudRun = await port.describeCloudRunService({
      serviceName: options.serviceName,
      region: options.region,
      projectId: options.projectId,
    });
  } catch (error) {
    throw new Error(
      `Error: Failed to query Cloud Run service ${options.serviceName} in ${options.region}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }

  if (!Value.Check(CloudRunServiceDescriptorSchema, rawCloudRun)) {
    throw new Error('Cloud Run service descriptor failed schema validation');
  }

  const uri =
    rawCloudRun.uri ?? rawCloudRun.status?.url ?? rawCloudRun.status?.address?.url;
  if (!uri || uri !== expectedUrl) {
    throw new Error(`Cloud Run URI mismatch: expected "${expectedUrl}", got "${uri ?? ''}"`);
  }

  const latestReady =
    rawCloudRun.latestReadyRevisionName ?? rawCloudRun.status?.latestReadyRevisionName;
  const latestCreated =
    rawCloudRun.latestCreatedRevisionName ?? rawCloudRun.status?.latestCreatedRevisionName;
  if (!latestReady || latestReady !== latestCreated) {
    throw new Error(
      `Cloud Run revision mismatch: latestReady="${latestReady ?? ''}", latestCreated="${
        latestCreated ?? ''
      }"`
    );
  }

  const conditions = rawCloudRun.status?.conditions ?? rawCloudRun.conditions ?? [];
  const readyCond = conditions.find((c) => c.type === 'Ready');
  if (!readyCond || readyCond.status !== 'True') {
    throw new Error(
      `Cloud Run Ready condition status is not True: ${JSON.stringify(readyCond)}`
    );
  }

  log(`✓ Cloud Run revision readiness verified: ${latestReady} (Ready=True, URI=${uri})`);

  if (options.requiredTemplateEnvVars && options.requiredTemplateEnvVars.length > 0) {
    const containerEnvs =
      rawCloudRun.spec?.template?.spec?.containers?.[0]?.env ??
      rawCloudRun.template?.containers?.[0]?.env ??
      [];
    const envMap = new Map(containerEnvs.map((entry) => [entry.name, entry.value]));

    for (const envVarName of options.requiredTemplateEnvVars) {
      if (!envMap.has(envVarName)) {
        throw new Error(
          `Cloud Run service ${options.serviceName} is missing required template env var "${envVarName}"`
        );
      }
      const envValue = envMap.get(envVarName) ?? '';
      if (!isValidDriveFileId(envValue)) {
        throw new Error(
          `Cloud Run service ${options.serviceName} has invalid Drive file ID in template env var "${envVarName}"`
        );
      }
    }
    log(
      `✓ Cloud Run template env vars verified (${options.requiredTemplateEnvVars.join(', ')})`
    );
  }

  // Check 2: Workspace Add-on Deployment Trigger Alignment
  log('==> Check 2: Workspace Add-on Deployment Trigger Alignment');
  let rawAddon: unknown;
  try {
    rawAddon = await port.describeWorkspaceAddonDeployment({
      repoName: options.repoName,
      projectId: options.projectId,
    });
  } catch (error) {
    throw new Error(
      `Error: Failed to query Workspace Add-on deployment ${options.repoName}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }

  if (!Value.Check(WorkspaceAddonDeploymentDescriptorSchema, rawAddon)) {
    throw new Error('Workspace Add-on deployment descriptor failed schema validation');
  }

  const expectedTrigger = `${expectedUrl}/workspace/homepage`;
  const runFunction = rawAddon.addOns?.common?.homepageTrigger?.runFunction;
  if (runFunction !== expectedTrigger) {
    throw new Error(
      `Workspace Add-on trigger mismatch: expected "${expectedTrigger}", got "${
        runFunction ?? ''
      }"`
    );
  }

  log(`✓ Workspace Add-on homepageTrigger verified: ${runFunction}`);

  if (expectedPickerUrl) {
    const expectedPrefix = `${expectedPickerUrl}/`;
    const prefixes = rawAddon.addOns?.common?.openLinkUrlPrefixes ?? [];
    if (!prefixes.includes(expectedPrefix)) {
      throw new Error(
        `Workspace Add-on openLinkUrlPrefixes mismatch: expected "${expectedPrefix}" in [${prefixes.join(', ')}]`
      );
    }
    log(`✓ Workspace Add-on openLinkUrlPrefixes verified: ${expectedPrefix}`);
  }

  // Check 3: Cloud Run IAM Privacy Check (Unauthenticated Probe)
  log('==> Check 3: Cloud Run IAM Privacy Check (Unauthenticated Probe)');
  const unauthResp = await port.postWorkspaceHomepage({
    url: expectedTrigger,
  });

  if (unauthResp.status !== 401 && unauthResp.status !== 403) {
    throw new Error(
      `Error: Cloud Run IAM privacy check failed: unauthenticated POST to ${expectedTrigger} returned HTTP ${unauthResp.status} (expected 401 or 403)`
    );
  }

  log(`✓ IAM privacy verified: unauthenticated request rejected with HTTP ${unauthResp.status}`);

  // Check 4: Live Container & Workspace Addon Execution (Authenticated OIDC Probe)
  log('==> Check 4: Live Container & Workspace Addon Execution (Authenticated OIDC Probe)');
  const trimmedCredential = options.oidcBearerCredential.trim();
  if (!trimmedCredential) {
    throw new Error(`Error: Failed to obtain OIDC identity token for audience: ${expectedUrl}`);
  }

  const authResp = await port.postWorkspaceHomepage({
    url: expectedTrigger,
    authorizationBearer: trimmedCredential,
  });

  if (authResp.status !== 200) {
    throw new Error(
      `Error: Authenticated probe failed with HTTP ${authResp.status} (expected 200)\nResponse body: ${authResp.body}`
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(authResp.body);
  } catch (error) {
    throw new Error(`Response is not valid JSON: ${authResp.body}`, { cause: error });
  }

  if (!Value.Check(WorkspaceCardResponseSchema, parsedBody)) {
    throw new Error(
      `Response is not a valid Google Workspace Card response: ${JSON.stringify(parsedBody)}`
    );
  }

  log('✓ Authenticated Workspace Add-on execution verified (valid Card JSON received)');

  let pickerIndexStatusCode: number | undefined;
  let pickerConfigStatusCode: number | undefined;

  if (expectedPickerUrl) {
    // Check 5: Picker Service HTML & Headers Probe (GET /)
    log('==> Check 5: Picker Service HTML & Headers Probe');
    const pickerIndexUrl = `${expectedPickerUrl}/`;
    const pickerIndexResp = await port.getHttp({ url: pickerIndexUrl });
    if (pickerIndexResp.status !== 200) {
      throw new Error(
        `Error: Picker index probe failed with HTTP ${pickerIndexResp.status} (expected 200)`
      );
    }
    if ('cross-origin-opener-policy' in pickerIndexResp.headers) {
      throw new Error(
        'Error: Picker index response must not include Cross-Origin-Opener-Policy header'
      );
    }
    if ('cross-origin-embedder-policy' in pickerIndexResp.headers) {
      throw new Error(
        'Error: Picker index response must not include Cross-Origin-Embedder-Policy header'
      );
    }
    const csp = pickerIndexResp.headers['content-security-policy']?.trim();
    if (!csp) {
      throw new Error(
        'Error: Picker index response is missing Content-Security-Policy header'
      );
    }
    pickerIndexStatusCode = pickerIndexResp.status;
    log('✓ Picker index HTML and security headers verified');

    // Check 6: Picker Runtime Config Probe (GET /config.json)
    log('==> Check 6: Picker Runtime Config Probe');
    const pickerConfigUrl = `${expectedPickerUrl}/config.json`;
    const pickerConfigResp = await port.getHttp({ url: pickerConfigUrl });
    if (pickerConfigResp.status !== 200) {
      throw new Error(
        `Error: Picker config probe failed with HTTP ${pickerConfigResp.status} (expected 200)`
      );
    }
    const cacheControl = pickerConfigResp.headers['cache-control'] ?? '';
    const cacheDirectives = cacheControl
      .toLowerCase()
      .split(',')
      .map((directive) => directive.trim());
    if (!cacheDirectives.includes('no-store')) {
      throw new Error(
        `Error: Picker config response must include "Cache-Control: no-store", got "${cacheControl}"`
      );
    }
    let parsedConfig: unknown;
    try {
      parsedConfig = JSON.parse(pickerConfigResp.body);
    } catch (error) {
      throw new Error(
        `Picker config response is not valid JSON: ${pickerConfigResp.body}`,
        { cause: error }
      );
    }
    if (
      !Value.Check(PickerConfigSchema, parsedConfig) ||
      !parsedConfig.clientId.trim() ||
      !parsedConfig.apiKey.trim() ||
      !parsedConfig.appId.trim()
    ) {
      throw new Error(
        `Picker config response failed validation: ${JSON.stringify(parsedConfig)}`
      );
    }
    pickerConfigStatusCode = pickerConfigResp.status;
    log(`✓ Picker runtime config verified (env=${parsedConfig.env})`);
  }

  return {
    readyRevisionName: latestReady,
    serviceUri: uri,
    homepageTriggerUrl: runFunction,
    unauthenticatedStatusCode: unauthResp.status,
    authenticatedStatusCode: authResp.status,
    pickerIndexStatusCode,
    pickerConfigStatusCode,
  };
}

function normalizeHeaders(headers: Headers): Record<string, string> {
  const normalized: Record<string, string> = {};
  headers.forEach((value, key) => {
    normalized[key.toLowerCase()] = value;
  });
  return normalized;
}

/**
 * Production adapter for DeploymentReadinessPort using gcloud CLI and native fetch.
 */
export function createCliAndHttpReadinessAdapter(
  log?: (message: string) => void
): DeploymentReadinessPort {
  return {
    log,
    async describeCloudRunService({ serviceName, region, projectId }) {
      const stdout = execFileSync(
        'gcloud',
        [
          'run',
          'services',
          'describe',
          serviceName,
          `--region=${region}`,
          `--project=${projectId}`,
          '--format=json',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
      return JSON.parse(stdout);
    },
    async describeWorkspaceAddonDeployment({ repoName, projectId }) {
      const stdout = execFileSync(
        'gcloud',
        [
          'workspace-add-ons',
          'deployments',
          'describe',
          repoName,
          `--project=${projectId}`,
          '--format=json',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
      return JSON.parse(stdout);
    },
    async postWorkspaceHomepage({ url, authorizationBearer }) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authorizationBearer) {
        headers['Authorization'] = `Bearer ${authorizationBearer}`;
      }
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: '{}',
      });
      const body = await response.text();
      return {
        status: response.status,
        body,
        headers: normalizeHeaders(response.headers),
      };
    },
    async getHttp({ url }) {
      const response = await fetch(url, {
        method: 'GET',
      });
      const body = await response.text();
      return {
        status: response.status,
        body,
        headers: normalizeHeaders(response.headers),
      };
    },
  };
}
