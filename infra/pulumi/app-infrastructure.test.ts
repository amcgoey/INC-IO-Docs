import { describe, it, expect, beforeEach, beforeAll, vi } from "vitest";
import * as pulumi from "@pulumi/pulumi";
import * as fs from "fs";
import * as path from "path";
import * as YAML from "yaml";

const EXPECTED_REQUIRED_APIS = [
  "artifactregistry.googleapis.com",
  "run.googleapis.com",
  "compute.googleapis.com",
  "drive.googleapis.com",
  "appsmarket.googleapis.com",
  "gsuiteaddons.googleapis.com",
  "gmail.googleapis.com",
  "docs.googleapis.com",
  "sheets.googleapis.com",
  "picker.googleapis.com",
];

function promiseOf<T>(output: pulumi.Output<T>): Promise<T> {
  return new Promise((resolve) => output.apply(resolve));
}

let resources: Record<string, { type: string; inputs: Record<string, unknown> }> = {};

function registerPulumiMocks(pulumiRuntime: typeof pulumi.runtime): void {
  pulumiRuntime.setMocks({
    newResource: (args: pulumi.runtime.MockResourceArgs): { id: string; state: Record<string, unknown> } => {
      resources[args.name] = {
        type: args.type,
        inputs: args.inputs,
      };

      const state: Record<string, unknown> = { ...args.inputs };
      if (args.type === "gcp:serviceaccount/account:Account") {
        state.email = `${(args.inputs.accountId as string) || args.name}@mock-project.iam.gserviceaccount.com`;
      }
      if (args.type.includes("cloudrunv2/service:Service")) {
        state.uri = `https://${(args.inputs.name as string) || args.name}-mock.a.run.app`;
        state.name = args.inputs.name || args.name;
        state.location = args.inputs.location || "us-east4";
      }
      if (args.type.includes("artifactregistry/repository:Repository")) {
        state.name = `projects/mock-project/locations/${(args.inputs.location as string) || "us-east4"}/repositories/${(args.inputs.repositoryId as string) || args.name}`;
      }
      if (args.type.includes("projects/serviceIdentity:ServiceIdentity")) {
        state.email = `service-mock@gcp-sa-gsuiteaddons.iam.gserviceaccount.com`;
        state.member = `serviceAccount:${state.email}`;
      }

      return {
        id: args.name + "_id",
        state,
      };
    },
    call: (args: pulumi.runtime.MockCallArgs) => {
      if (args.token === "gcp:organizations/getProject:getProject") {
        const projectId = (args.inputs as { projectId?: string })?.projectId;
        if (projectId === "inc-io-docs-prod") {
          return { number: "987654321098", projectId };
        }
        if (projectId === "inc-io-docs-dev") {
          return { number: "137115190443", projectId };
        }
        return { number: "123456789012", projectId };
      }
      return args.inputs;
    },
  });
}

beforeAll(() => {
  registerPulumiMocks(pulumi.runtime);
});

beforeEach(() => {
  resources = {};
});

describe("AppInfrastructure ComponentResource", () => {
  it("creates dev stack with dedicated runtime SA, Workspace Add-ons service identity, and least-privilege IAM", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const infra = new AppInfrastructure("dev-infra", {
      projectId: "inc-io-docs-dev",
      region: "us-east4",
      repositoryName: "inc-io-docs",
      serviceName: "inc-io-docs-dev",
      invokerName: "addon-invoker",
      port: 8080,
    });

    const repoUrl = await promiseOf(infra.repositoryUrl);
    const serviceUrl = await promiseOf(infra.serviceUrl);
    const invokerEmail = await promiseOf(infra.invokerServiceAccountEmail);
    const runtimeSaEmail = await promiseOf(infra.runtimeServiceAccount.email);
    const runtimeSaAccountId = await promiseOf(infra.runtimeServiceAccount.accountId);
    const invokerIamId = await promiseOf(infra.invokerIamMember.id);
    const workspaceIamId = await promiseOf(infra.workspaceIamMember.id);

    expect(repoUrl).toContain("us-east4-docker.pkg.dev/inc-io-docs-dev/inc-io-docs");
    expect(serviceUrl).toBe("https://inc-io-docs-dev-mock.a.run.app");
    expect(invokerEmail).toBe("addon-invoker@mock-project.iam.gserviceaccount.com");
    expect(runtimeSaEmail).toBe("addon-runtime@mock-project.iam.gserviceaccount.com");
    expect(runtimeSaAccountId).toBe("addon-runtime");
    expect(invokerIamId).toBeDefined();
    expect(workspaceIamId).toBeDefined();

    // Check all 9 required GCP APIs are enabled with disableOnDestroy: false
    const devApiResources = Object.values(resources).filter(
      (r) => r.type === "gcp:projects/service:Service"
    );
    expect(devApiResources).toHaveLength(EXPECTED_REQUIRED_APIS.length);
    expect(devApiResources.map((r) => r.inputs.service).sort()).toEqual(
      [...EXPECTED_REQUIRED_APIS].sort()
    );
    for (const apiRes of devApiResources) {
      expect(apiRes.inputs.disableOnDestroy).toBe(false);
      expect(apiRes.inputs.project).toBe("inc-io-docs-dev");
    }

    // Check Artifact Registry repository resource
    const repoRes = Object.values(resources).find(
      (r) => r.type.includes("artifactregistry/repository:Repository")
    );
    expect(repoRes).toBeDefined();
    expect(repoRes?.inputs.format).toBe("DOCKER");
    expect(repoRes?.inputs.repositoryId).toBe("inc-io-docs");
    expect(repoRes?.inputs.project).toBe("inc-io-docs-dev");

    // Check Invoker Service Account resource
    const invokerSaRes = Object.values(resources).find(
      (r) => r.type.includes("serviceaccount/account:Account") && r.inputs.accountId === "addon-invoker"
    );
    expect(invokerSaRes).toBeDefined();
    expect(invokerSaRes?.inputs.displayName).toBe("Dedicated Cloud Run Invoker for Workspace Add-on");

    // Check Runtime Service Account resource (zero project IAM bindings)
    const runtimeSaRes = Object.values(resources).find(
      (r) => r.type.includes("serviceaccount/account:Account") && r.inputs.accountId === "addon-runtime"
    );
    expect(runtimeSaRes).toBeDefined();
    expect(runtimeSaRes?.inputs.displayName).toBe("Zero-Privilege Cloud Run Runtime Service Account");
    expect(runtimeSaRes?.inputs.project).toBe("inc-io-docs-dev");

    // Verify zero project-level IAM bindings created for addon-runtime
    const runtimeSaBindings = Object.values(resources).filter(
      (r) =>
        r.type.includes("IAM") &&
        (r.inputs.member as string)?.includes("addon-runtime")
    );
    expect(runtimeSaBindings.length).toBe(0);

    // Check Workspace Add-ons Service Identity resource
    const serviceIdentityRes = Object.values(resources).find(
      (r) => r.type.includes("projects/serviceIdentity:ServiceIdentity")
    );
    expect(serviceIdentityRes).toBeDefined();
    expect(serviceIdentityRes?.inputs.service).toBe("gsuiteaddons.googleapis.com");
    expect(serviceIdentityRes?.inputs.project).toBe("inc-io-docs-dev");

    // Check Cloud Run Service resource
    const runRes = Object.values(resources).find(
      (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "inc-io-docs-dev"
    );
    expect(runRes).toBeDefined();
    expect(runRes?.inputs.location).toBe("us-east4");
    expect(runRes?.inputs.name).toBe("inc-io-docs-dev");
    expect(runRes?.inputs.project).toBe("inc-io-docs-dev");

    // Check Cloud Run template serviceAccount attachment and concurrency limit
    const template = runRes?.inputs.template as {
      serviceAccount?: string;
      maxInstanceRequestConcurrency?: number;
      containers?: Array<{ envs?: Array<{ name: string; value: string }> }>;
    };
    expect(template?.serviceAccount).toBe("addon-runtime@mock-project.iam.gserviceaccount.com");
    expect(template?.maxInstanceRequestConcurrency).toBeGreaterThanOrEqual(4);
    expect(template?.maxInstanceRequestConcurrency).toBeLessThanOrEqual(8);
    expect(template?.maxInstanceRequestConcurrency).toBe(4);

    // Check Cloud Run container envs
    const envs = template?.containers?.[0]?.envs;
    expect(envs).toContainEqual({
      name: "NODE_ENV",
      value: "production",
    });
    expect(envs).toContainEqual({
      name: "NODE_OPTIONS",
      value: "--max-old-space-size=3584",
    });
    expect(envs).toContainEqual({
      name: "SKIP_SPACE_VALIDATION",
      value: "true",
    });

    // Check IAM Bindings for Cloud Run: exactly 2 (invoker SA and workspace add-ons SA)
    const iamBindings = Object.values(resources).filter(
      (r) => r.type.includes("ServiceIamMember")
    );
    expect(iamBindings.length).toBe(2);

    const invokerIamRes = iamBindings.find(
      (r) => r.inputs.member === "serviceAccount:addon-invoker@mock-project.iam.gserviceaccount.com"
    );
    expect(invokerIamRes).toBeDefined();
    expect(invokerIamRes?.inputs.role).toBe("roles/run.invoker");

    const workspaceIamRes = iamBindings.find(
      (r) => r.inputs.member === "serviceAccount:service-137115190443@gcp-sa-gsuiteaddons.iam.gserviceaccount.com"
    );
    expect(workspaceIamRes).toBeDefined();
    expect(workspaceIamRes?.inputs.role).toBe("roles/run.invoker");

    // Verify NO public access (allUsers / allAuthenticatedUsers) IAM binding exists
    const publicAccessBinding = Object.values(resources).find(
      (r) =>
        r.type.includes("Iam") &&
        (r.inputs.member === "allUsers" ||
          r.inputs.member === "allAuthenticatedUsers" ||
          (r.inputs.members as string[])?.includes("allUsers") ||
          (r.inputs.members as string[])?.includes("allAuthenticatedUsers"))
    );
    expect(publicAccessBinding).toBeUndefined();
  });

  it("creates prod stack with dynamically resolved prod project number and runtime SA", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const prodInfra = new AppInfrastructure("prod-infra", {
      projectId: "inc-io-docs-prod",
      region: "us-east4",
      repositoryName: "inc-io-docs",
      serviceName: "inc-io-docs-prod",
      invokerName: "addon-invoker",
    });

    const repoUrl = await promiseOf(prodInfra.repositoryUrl);
    const serviceUrl = await promiseOf(prodInfra.serviceUrl);
    const prodRuntimeSaEmail = await promiseOf(prodInfra.runtimeServiceAccount.email);
    const prodRuntimeSaAccountId = await promiseOf(prodInfra.runtimeServiceAccount.accountId);
    const invokerIamId = await promiseOf(prodInfra.invokerIamMember.id);
    const workspaceIamId = await promiseOf(prodInfra.workspaceIamMember.id);

    expect(repoUrl).toContain("us-east4-docker.pkg.dev/inc-io-docs-prod/inc-io-docs");
    expect(serviceUrl).toBe("https://inc-io-docs-prod-mock.a.run.app");
    expect(prodRuntimeSaEmail).toBe("addon-runtime@mock-project.iam.gserviceaccount.com");
    expect(prodRuntimeSaAccountId).toBe("addon-runtime");
    expect(invokerIamId).toBeDefined();
    expect(workspaceIamId).toBeDefined();

    // Check all 9 required GCP APIs are enabled with disableOnDestroy: false
    const prodApiResources = Object.values(resources).filter(
      (r) => r.type === "gcp:projects/service:Service"
    );
    expect(prodApiResources).toHaveLength(EXPECTED_REQUIRED_APIS.length);
    expect(prodApiResources.map((r) => r.inputs.service).sort()).toEqual(
      [...EXPECTED_REQUIRED_APIS].sort()
    );
    for (const apiRes of prodApiResources) {
      expect(apiRes.inputs.disableOnDestroy).toBe(false);
      expect(apiRes.inputs.project).toBe("inc-io-docs-prod");
    }

    // Verify zero project-level IAM bindings created for addon-runtime
    const prodRuntimeSaBindings = Object.values(resources).filter(
      (r) =>
        /iam/i.test(r.type) &&
        (r.inputs.member as string)?.includes("addon-runtime")
    );
    expect(prodRuntimeSaBindings.length).toBe(0);

    // Check Cloud Run Service
    const runRes = Object.values(resources).find(
      (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "inc-io-docs-prod"
    );
    expect(runRes).toBeDefined();
    expect(runRes?.inputs.project).toBe("inc-io-docs-prod");

    const template = runRes?.inputs.template as {
      serviceAccount?: string;
      maxInstanceRequestConcurrency?: number;
      containers?: Array<{ envs?: Array<{ name: string; value: string }> }>;
    };
    expect(template?.serviceAccount).toBe("addon-runtime@mock-project.iam.gserviceaccount.com");
    expect(template?.maxInstanceRequestConcurrency).toBe(4);
    expect(template?.containers?.[0]?.envs).toContainEqual({
      name: "NODE_ENV",
      value: "production",
    });

    // Check workspace IAM member dynamically resolved to prod project number 987654321098
    const iamBindings = Object.values(resources).filter(
      (r) => r.type.includes("ServiceIamMember")
    );
    const workspaceIamRes = iamBindings.find(
      (r) => r.inputs.member === "serviceAccount:service-987654321098@gcp-sa-gsuiteaddons.iam.gserviceaccount.com"
    );
    expect(workspaceIamRes).toBeDefined();
    expect(workspaceIamRes?.inputs.role).toBe("roles/run.invoker");
    expect(workspaceIamRes?.inputs.project).toBe("inc-io-docs-prod");

    // Zero public access bindings
    const publicAccessBinding = Object.values(resources).find(
      (r) =>
        r.type.includes("Iam") &&
        (r.inputs.member === "allUsers" || r.inputs.member === "allAuthenticatedUsers")
    );
    expect(publicAccessBinding).toBeUndefined();
  });

  it("fails fast when neither args.projectId nor gcp:project is configured", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    expect(() => {
      new AppInfrastructure("fail-infra", {});
    }).toThrow(/gcp:project|project/i);
  });

  it("supports custom runtimeAccountName when provided", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const infra = new AppInfrastructure("custom-infra", {
      projectId: "inc-io-docs-dev",
      runtimeAccountName: "custom-addon-runtime",
    });

    await promiseOf(infra.serviceUrl);
    await promiseOf(infra.workspaceIamMember.id);
    const customRuntimeEmail = await promiseOf(infra.runtimeServiceAccount.email);
    const customRuntimeAccountId = await promiseOf(infra.runtimeServiceAccount.accountId);

    expect(customRuntimeEmail).toBe("custom-addon-runtime@mock-project.iam.gserviceaccount.com");
    expect(customRuntimeAccountId).toBe("custom-addon-runtime");

    const runtimeSaRes = Object.values(resources).find(
      (r) => r.type.includes("serviceaccount/account:Account") && r.inputs.accountId === "custom-addon-runtime"
    );
    expect(runtimeSaRes).toBeDefined();

    const runRes = Object.values(resources).find(
      (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "custom-infra"
    );
    const template = runRes?.inputs.template as { serviceAccount?: string };
    expect(template?.serviceAccount).toBe("custom-addon-runtime@mock-project.iam.gserviceaccount.com");
  });

  it("binds custom container image when args.image is provided", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const infra = new AppInfrastructure("custom-image-infra", {
      projectId: "inc-io-docs-dev",
      image: "custom-image:v1",
    });

    await promiseOf(infra.serviceUrl);

    const runRes = Object.values(resources).find(
      (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "custom-image-infra"
    );
    expect(runRes).toBeDefined();

    const template = runRes?.inputs.template as {
      containers?: Array<{ image?: string }>;
    };
    expect(template?.containers?.[0]?.image).toBe("custom-image:v1");
  });

  it("falls back to default hello container image when args.image is omitted or undefined", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const infra = new AppInfrastructure("default-image-infra", {
      projectId: "inc-io-docs-dev",
    });

    await promiseOf(infra.serviceUrl);

    const runRes = Object.values(resources).find(
      (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "default-image-infra"
    );
    expect(runRes).toBeDefined();

    const template = runRes?.inputs.template as {
      containers?: Array<{ image?: string }>;
    };
    expect(template?.containers?.[0]?.image).toBe("us-docker.pkg.dev/cloudrun/container/hello");
  });

  it("injects SUBMITTAL_COVER_SHEET_TEMPLATE_ID env when valid, omits when undefined, and rejects invalid values", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const configuredInfra = new AppInfrastructure("template-configured", {
      projectId: "inc-io-docs-dev",
      submittalCoverSheetTemplateId: pulumi.secret("mock-submittal-cover-sheet-template-id"),
    });
    const configuredTemplate = await promiseOf(configuredInfra.service.template);
    expect(configuredTemplate?.containers?.[0]?.envs).toContainEqual({
      name: "SUBMITTAL_COVER_SHEET_TEMPLATE_ID",
      value: "mock-submittal-cover-sheet-template-id",
    });

    const omittedInfra = new AppInfrastructure("template-omitted", {
      projectId: "inc-io-docs-dev",
    });
    const omittedTemplate = await promiseOf(omittedInfra.service.template);
    expect(
      omittedTemplate?.containers?.[0]?.envs?.some(
        (envVar) => envVar.name === "SUBMITTAL_COVER_SHEET_TEMPLATE_ID"
      )
    ).toBe(false);

    const invalidCases = [
      { label: "blank", value: "   " },
      { label: "null-string", value: "null" },
      { label: "undefined-string", value: "undefined" },
      { label: "drive-url", value: "https://drive.google.com/file/d/1HuC6itM4HozzKwN7xuJVpKJw5YxVv2-F/view" },
    ];

    for (const invalidCase of invalidCases) {
      expect(() => {
        new AppInfrastructure(`template-invalid-${invalidCase.label}`, {
          projectId: "inc-io-docs-dev",
          submittalCoverSheetTemplateId: invalidCase.value,
        });
      }).toThrow(/Invalid submittalCoverSheetTemplateId/);
    }
  });

  it("defaults scaling.minInstanceCount to 0, applies custom minInstances, retains concurrency/resources, and rejects invalid values", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const defaultInfra = new AppInfrastructure("min-instances-default", {
      projectId: "inc-io-docs-dev",
    });
    const defaultTemplate = await promiseOf(defaultInfra.service.template);
    expect(defaultTemplate?.scaling?.minInstanceCount).toBe(0);
    expect(defaultTemplate?.maxInstanceRequestConcurrency).toBe(4);
    expect(defaultTemplate?.containers?.[0]?.resources?.limits).toEqual({
      cpu: "2",
      memory: "4Gi",
    });

    const customInfra = new AppInfrastructure("min-instances-custom", {
      projectId: "inc-io-docs-prod",
      minInstances: 2,
    });
    const customTemplate = await promiseOf(customInfra.service.template);
    expect(customTemplate?.scaling?.minInstanceCount).toBe(2);
    expect(customTemplate?.maxInstanceRequestConcurrency).toBe(4);
    expect(customTemplate?.containers?.[0]?.resources?.limits).toEqual({
      cpu: "2",
      memory: "4Gi",
    });

    for (const invalidMin of [-1, 1.5, Number.NaN]) {
      expect(() => {
        new AppInfrastructure(`min-instances-invalid-${String(invalidMin)}`, {
          projectId: "inc-io-docs-dev",
          minInstances: invalidMin,
        });
      }).toThrow(/Invalid minInstances/);
    }
  });

  it("injects WORKSPACE_ADDON_OAUTH_CLIENT_ID env when valid, omits when undefined, rejects invalid values, and creates zero new IAM roles or logging metrics", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

      const configuredInfra = new AppInfrastructure("oauth-configured", {
      projectId: "inc-io-docs-dev",
      workspaceAddonOauthClientId: "  1234567890-abc.apps.googleusercontent.com  ",
    });
    const configuredTemplate = await promiseOf(configuredInfra.service.template);
    expect(configuredTemplate?.containers?.[0]?.envs).toContainEqual({
      name: "WORKSPACE_ADDON_OAUTH_CLIENT_ID",
      value: "1234567890-abc.apps.googleusercontent.com",
    });
    const configuredRunRes = Object.values(resources).find(
      (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "oauth-configured"
    );
    expect(configuredRunRes?.inputs.template).not.toHaveProperty("4dabf18193072939515e22adb298388d");

    // Zero new IAM bindings (still only invoker + workspace add-on SA) and zero logging metrics
    const iamResources = Object.values(resources).filter((r) => /iam/i.test(r.type));
    expect(iamResources).toHaveLength(2);
    const loggingMetrics = Object.values(resources).filter((r) =>
      r.type.startsWith("gcp:logging/")
    );
    expect(loggingMetrics).toHaveLength(0);

    const omittedInfra = new AppInfrastructure("oauth-omitted", {
      projectId: "inc-io-docs-dev",
    });
    const omittedTemplate = await promiseOf(omittedInfra.service.template);
    expect(
      omittedTemplate?.containers?.[0]?.envs?.some(
        (envVar) => envVar.name === "WORKSPACE_ADDON_OAUTH_CLIENT_ID"
      )
    ).toBe(false);

    const invalidCases = [
      { label: "empty", value: "" },
      { label: "blank", value: "   " },
      { label: "null-string", value: "null" },
      { label: "undefined-string", value: "undefined" },
      { label: "whitespace", value: "client id with spaces" },
    ];

    for (const invalidCase of invalidCases) {
      expect(() => {
        new AppInfrastructure(`oauth-invalid-${invalidCase.label}`, {
          projectId: "inc-io-docs-dev",
          workspaceAddonOauthClientId: invalidCase.value,
        });
      }).toThrow(/Invalid workspaceAddonOauthClientId/);
    }
  });

  it("maintains structural parity between Pulumi.dev.yaml and Pulumi.prod.yaml", () => {
    const devPath = path.resolve(__dirname, "Pulumi.dev.yaml");
    const prodPath = path.resolve(__dirname, "Pulumi.prod.yaml");

    expect(fs.existsSync(devPath)).toBe(true);
    expect(fs.existsSync(prodPath)).toBe(true);

    const devContent = fs.readFileSync(devPath, "utf8");
    const prodContent = fs.readFileSync(prodPath, "utf8");

    const devYaml = YAML.parse(devContent);
    const prodYaml = YAML.parse(prodContent);

    // Top-level structure
    expect(Object.keys(devYaml).sort()).toEqual(Object.keys(prodYaml).sort());
    expect(typeof devYaml.encryptionsalt).toBe("string");
    expect(devYaml.encryptionsalt.length).toBeGreaterThan(0);
    expect(typeof prodYaml.encryptionsalt).toBe("string");
    expect(prodYaml.encryptionsalt.length).toBeGreaterThan(0);

    // Config keys parity
    expect(Object.keys(devYaml.config).sort()).toEqual(Object.keys(prodYaml.config).sort());

    // Dev values
    expect(devYaml.config["gcp:project"]).toBe("inc-io-docs-dev");
    expect(devYaml.config["gcp:region"]).toBe("us-east4");
    expect(devYaml.config["inc-io-docs-infra:repositoryName"]).toBe("inc-io-docs");
    expect(devYaml.config["inc-io-docs-infra:serviceName"]).toBe("inc-io-docs-dev");
    expect(devYaml.config["inc-io-docs-infra:invokerName"]).toBe("addon-invoker");
    expect(devYaml.config["inc-io-docs-infra:minInstances"]).toBe(0);
    expect(devYaml.config["inc-io-docs-infra:pickerServiceName"]).toBe("inc-io-docs-picker-dev");
    expect(devYaml.config["inc-io-docs-infra:pickerEnv"]).toBe("dev");

    // Prod values
    expect(prodYaml.config["gcp:project"]).toBe("inc-io-docs-prod");
    expect(prodYaml.config["gcp:region"]).toBe("us-east4");
    expect(prodYaml.config["inc-io-docs-infra:repositoryName"]).toBe("inc-io-docs");
    expect(prodYaml.config["inc-io-docs-infra:serviceName"]).toBe("inc-io-docs-prod");
    expect(prodYaml.config["inc-io-docs-infra:invokerName"]).toBe("addon-invoker");
    expect(prodYaml.config["inc-io-docs-infra:minInstances"]).toBe(0);
    expect(prodYaml.config["inc-io-docs-infra:pickerServiceName"]).toBe("inc-io-docs-picker-prod");
    expect(prodYaml.config["inc-io-docs-infra:pickerEnv"]).toBe("prod");
  });

  it("wires minInstances and required non-secret workspaceAddonOauthClientId through the Pulumi entrypoint", async () => {
    const previousConfig = pulumi.runtime.allConfig();
    try {
      vi.resetModules();
      const freshPulumiMissing = await import("@pulumi/pulumi");
      registerPulumiMocks(freshPulumiMissing.runtime);
      freshPulumiMissing.runtime.setAllConfig(
        {
          "gcp:project": "inc-io-docs-dev",
          "gcp:region": "us-east4",
          "inc-io-docs-infra:submittalCoverSheetTemplateId": "mock-submittal-cover-sheet-template-id",
        },
        ["inc-io-docs-infra:submittalCoverSheetTemplateId"]
      );

      await expect(import("./index")).rejects.toThrow(/workspaceAddonOauthClientId/);

      vi.resetModules();
      const freshPulumiMissingPickerClientId = await import("@pulumi/pulumi");
      registerPulumiMocks(freshPulumiMissingPickerClientId.runtime);
      freshPulumiMissingPickerClientId.runtime.setAllConfig(
        {
          "gcp:project": "inc-io-docs-dev",
          "gcp:region": "us-east4",
          "inc-io-docs-infra:submittalCoverSheetTemplateId": "mock-submittal-cover-sheet-template-id",
          "inc-io-docs-infra:workspaceAddonOauthClientId": "1234567890-dev.apps.googleusercontent.com",
        },
        ["inc-io-docs-infra:submittalCoverSheetTemplateId"]
      );
      await expect(import("./index")).rejects.toThrow(/pickerOauthClientId/);

      vi.resetModules();
      const freshPulumiMissingPickerApiKey = await import("@pulumi/pulumi");
      registerPulumiMocks(freshPulumiMissingPickerApiKey.runtime);
      freshPulumiMissingPickerApiKey.runtime.setAllConfig(
        {
          "gcp:project": "inc-io-docs-dev",
          "gcp:region": "us-east4",
          "inc-io-docs-infra:submittalCoverSheetTemplateId": "mock-submittal-cover-sheet-template-id",
          "inc-io-docs-infra:workspaceAddonOauthClientId": "1234567890-dev.apps.googleusercontent.com",
          "inc-io-docs-infra:pickerOauthClientId": "picker-dev.apps.googleusercontent.com",
        },
        ["inc-io-docs-infra:submittalCoverSheetTemplateId"]
      );
      await expect(import("./index")).rejects.toThrow(/pickerApiKey/);

      vi.resetModules();
      resources = {};
      const freshPulumiConfigured = await import("@pulumi/pulumi");
      registerPulumiMocks(freshPulumiConfigured.runtime);
      freshPulumiConfigured.runtime.setAllConfig(
        {
          "gcp:project": "inc-io-docs-prod",
          "gcp:region": "us-east4",
          "inc-io-docs-infra:repositoryName": "inc-io-docs",
          "inc-io-docs-infra:serviceName": "inc-io-docs-prod",
          "inc-io-docs-infra:invokerName": "addon-invoker",
          "inc-io-docs-infra:minInstances": "1",
          "inc-io-docs-infra:pickerServiceName": "inc-io-docs-picker-prod",
          "inc-io-docs-infra:pickerEnv": "prod",
          "inc-io-docs-infra:submittalCoverSheetTemplateId": "mock-submittal-cover-sheet-template-id",
          "inc-io-docs-infra:workspaceAddonOauthClientId": "9876543210-prod.apps.googleusercontent.com",
          "inc-io-docs-infra:pickerOauthClientId": "picker-prod.apps.googleusercontent.com",
          "inc-io-docs-infra:pickerApiKey": "AIzaSyMockProdKey456",
        },
        [
          "inc-io-docs-infra:submittalCoverSheetTemplateId",
          "inc-io-docs-infra:pickerApiKey",
        ]
      );

      const entrypoint = await import("./index");
      const serviceUrl = await new Promise<string>((resolve) =>
        entrypoint.serviceUrl.apply(resolve)
      );
      expect(serviceUrl).toBe("https://inc-io-docs-prod-mock.a.run.app");
      const pickerUrl = await new Promise<string>((resolve) =>
        (entrypoint as { pickerUrl: pulumi.Output<string> }).pickerUrl.apply(resolve)
      );
      expect(pickerUrl).toBe("https://inc-io-docs-picker-prod-mock.a.run.app");

      const runRes = Object.values(resources).find(
        (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "inc-io-docs-prod"
      );
      expect(runRes).toBeDefined();
      type ServiceTemplateShape = {
        scaling?: { minInstanceCount?: number };
        containers?: Array<{ envs?: Array<{ name: string; value: string }> }>;
      };
      const rawTemplate = runRes?.inputs.template as
        | (ServiceTemplateShape & { value?: ServiceTemplateShape })
        | undefined;
      const template = rawTemplate?.value ?? rawTemplate;
      expect(template?.scaling?.minInstanceCount).toBe(1);
      expect(template?.containers?.[0]?.envs).toContainEqual({
        name: "WORKSPACE_ADDON_OAUTH_CLIENT_ID",
        value: "9876543210-prod.apps.googleusercontent.com",
      });

      const pickerRunRes = Object.values(resources).find(
        (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "inc-io-docs-picker-prod"
      );
      expect(pickerRunRes).toBeDefined();
      const rawPickerTemplate = pickerRunRes?.inputs.template as
        | (ServiceTemplateShape & { value?: ServiceTemplateShape })
        | undefined;
      const pickerTemplate = rawPickerTemplate?.value ?? rawPickerTemplate;
      expect(pickerTemplate?.containers?.[0]?.envs).toEqual(
        expect.arrayContaining([
          { name: "PICKER_APP_ID", value: "987654321098" },
          { name: "PICKER_ENV", value: "prod" },
          { name: "PICKER_OAUTH_CLIENT_ID", value: "picker-prod.apps.googleusercontent.com" },
          { name: "PICKER_API_KEY", value: "AIzaSyMockProdKey456" },
        ])
      );
    } finally {
      vi.resetModules();
      pulumi.runtime.setAllConfig(previousConfig);
    }
  });

  it("provisions public static Picker Cloud Run service, auto-derives PICKER_APP_ID, exports pickerUrl, and injects PICKER_URL/PICKER_ENV into private service", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const devInfra = new AppInfrastructure("picker-dev", {
      projectId: "inc-io-docs-dev",
      region: "us-east4",
      serviceName: "inc-io-docs-dev",
      pickerServiceName: "inc-io-docs-picker-dev",
      pickerEnv: "dev",
      pickerImage: "us-east4-docker.pkg.dev/inc-io-docs-dev/inc-io-docs/inc-io-docs-picker:latest",
      pickerOauthClientId: "  picker-client-dev.apps.googleusercontent.com  ",
      pickerApiKey: pulumi.secret("  AIzaSyMockDevKey123  "),
    });

    const pickerUrl = await promiseOf(devInfra.pickerUrl);
    expect(pickerUrl).toBe("https://inc-io-docs-picker-dev-mock.a.run.app");

    const pickerRes = Object.values(resources).find(
      (r) => r.type.includes("cloudrunv2/service:Service") && r.inputs.name === "inc-io-docs-picker-dev"
    );
    expect(pickerRes).toBeDefined();
    expect(pickerRes?.inputs.location).toBe("us-east4");
    expect(pickerRes?.inputs.project).toBe("inc-io-docs-dev");
    expect(pickerRes?.inputs.ingress).toBe("INGRESS_TRAFFIC_ALL");
    expect(pickerRes?.inputs.invokerIamDisabled).toBe(true);

    const pickerTemplate = await promiseOf(devInfra.pickerService.template);
    expect(pickerTemplate?.serviceAccount).toBe("addon-runtime@mock-project.iam.gserviceaccount.com");
    expect(pickerTemplate?.maxInstanceRequestConcurrency).toBe(80);
    expect(pickerTemplate?.scaling).toEqual({
      minInstanceCount: 0,
      maxInstanceCount: 3,
    });
    expect(pickerTemplate?.containers?.[0]?.image).toBe(
      "us-east4-docker.pkg.dev/inc-io-docs-dev/inc-io-docs/inc-io-docs-picker:latest"
    );
    expect(pickerTemplate?.containers?.[0]?.resources?.cpuIdle).toBe(true);
    expect(pickerTemplate?.containers?.[0]?.resources?.limits).toEqual({
      memory: "256Mi",
      cpu: "1",
    });
    expect(pickerTemplate?.containers?.[0]?.envs).toEqual(
      expect.arrayContaining([
        { name: "PICKER_APP_ID", value: "137115190443" },
        { name: "PICKER_ENV", value: "dev" },
        { name: "PICKER_OAUTH_CLIENT_ID", value: "picker-client-dev.apps.googleusercontent.com" },
        { name: "PICKER_API_KEY", value: "AIzaSyMockDevKey123" },
      ])
    );

    const addonTemplate = await promiseOf(devInfra.service.template);
    expect(addonTemplate?.containers?.[0]?.envs).toEqual(
      expect.arrayContaining([
        { name: "PICKER_URL", value: "https://inc-io-docs-picker-dev-mock.a.run.app" },
        { name: "PICKER_ENV", value: "dev" },
      ])
    );

    // Still only 2 ServiceIamMember bindings (none for pickerService)
    const iamBindings = Object.values(resources).filter(
      (r) => r.type.includes("ServiceIamMember")
    );
    expect(iamBindings).toHaveLength(2);

    // Default pickerServiceName, pickerEnv, and placeholder pickerImage when omitted
    resources = {};
    const defaultInfra = new AppInfrastructure("picker-default", {
      projectId: "inc-io-docs-prod",
    });
    const defaultPickerUrl = await promiseOf(defaultInfra.pickerUrl);
    expect(defaultPickerUrl).toBe("https://picker-default-picker-mock.a.run.app");
    const defaultPickerTemplate = await promiseOf(defaultInfra.pickerService.template);
    expect(defaultPickerTemplate?.containers?.[0]?.image).toBe(
      "us-docker.pkg.dev/cloudrun/container/hello"
    );
    expect(defaultPickerTemplate?.containers?.[0]?.envs).toEqual(
      expect.arrayContaining([
        { name: "PICKER_APP_ID", value: "987654321098" },
        { name: "PICKER_ENV", value: "dev" },
      ])
    );
  });

  it("omits optional Picker credentials when undefined and rejects invalid pickerOauthClientId, pickerApiKey, and pickerEnv synchronously and via Output", async () => {
    const { AppInfrastructure } = await import("./app-infrastructure");

    const omittedInfra = new AppInfrastructure("picker-creds-omitted", {
      projectId: "inc-io-docs-dev",
    });
    const omittedTemplate = await promiseOf(omittedInfra.pickerService.template);
    const envNames = omittedTemplate?.containers?.[0]?.envs?.map((e) => e.name) ?? [];
    expect(envNames).not.toContain("PICKER_OAUTH_CLIENT_ID");
    expect(envNames).not.toContain("PICKER_API_KEY");

    const invalidCases = [
      { label: "empty", value: "" },
      { label: "blank", value: "   " },
      { label: "null-string", value: "null" },
      { label: "undefined-string", value: "undefined" },
      { label: "whitespace", value: "value with spaces" },
    ];

    for (const invalidCase of invalidCases) {
      expect(() => {
        new AppInfrastructure(`picker-oauth-invalid-${invalidCase.label}`, {
          projectId: "inc-io-docs-dev",
          pickerOauthClientId: invalidCase.value,
        });
      }).toThrow(/Invalid pickerOauthClientId/);

      expect(() => {
        new AppInfrastructure(`picker-apikey-invalid-${invalidCase.label}`, {
          projectId: "inc-io-docs-dev",
          pickerApiKey: invalidCase.value,
        });
      }).toThrow(/Invalid pickerApiKey/);
    }

    expect(() => {
      new AppInfrastructure("picker-env-invalid", {
        projectId: "inc-io-docs-dev",
        pickerEnv: "staging" as "dev",
      });
    }).toThrow(/Invalid pickerEnv/);

    const asyncValid = new AppInfrastructure("picker-creds-async-valid", {
      projectId: "inc-io-docs-dev",
      pickerOauthClientId: pulumi.output("  async-client-id  "),
      pickerApiKey: pulumi.secret("  async-api-key  "),
      pickerEnv: pulumi.output("prod" as const),
    });
    const asyncPickerTemplate = await promiseOf(asyncValid.pickerService.template);
    expect(asyncPickerTemplate?.containers?.[0]?.envs).toEqual(
      expect.arrayContaining([
        { name: "PICKER_OAUTH_CLIENT_ID", value: "async-client-id" },
        { name: "PICKER_API_KEY", value: "async-api-key" },
        { name: "PICKER_ENV", value: "prod" },
      ])
    );
  });
});

